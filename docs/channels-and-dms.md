# Channels and direct messages

Conversations in Workchime are rows in one `channels` table with three kinds: public channels, private channels and DMs (1:1, self, or group of up to 9 people). Every conversation belongs to one company. This doc covers creating and finding conversations, membership, channel settings, the sidebar and rail that list them, and the unread, mention and read-cursor state. Messages inside a conversation are covered in [Messaging](messaging.md). The behaviour is the same on web and desktop (the desktop app loads the web app, see [Desktop app](desktop-app.md)). The Expo mobile app has its own screens built on the same tables and RPCs.

## What users can do

### Conversation kinds

| Kind | Name | Who can see it | Who can join |
| --- | --- | --- | --- |
| `public` | Required, unique per company (case-insensitive) | Owners, admins and members of the company (not guests) | Any non-guest company member, by joining themselves. Existing members can also add people. |
| `private` | Required, unique per company | Only its members | Only by being added by an existing member |
| `dm` | None (`name` is null). The title is built from the other members' names | Only its members | Fixed at creation. Nobody can join or leave. |

Super admins can also read every conversation of the company they are viewing, including private channels and DMs. See [Limitations and notes](#limitations-and-notes).

### Creating a channel

- Web: in the Home sidebar, click the `+` next to **Channels**. This opens the **Create a channel** modal (`CreateChannel` in `Modals.tsx`). It has three fields: a name (lowercased as you type; characters other than `a-z 0-9 _ - space` are dropped and anything past 80 characters is cut, and when that happens a note under the field says what names may contain), an optional topic (up to 250 characters, as with `/topic`), and a **Make private** checkbox. The name field has focus when the modal opens. An error is cleared as soon as you change anything.
- Mobile: tap the `+` in the Home header, then **Create a channel** (`new-channel.tsx`). The screen shows a `#slug` preview of the name.
- Both call the `create_channel(p_name, p_kind, p_topic)` RPC. The server trims the name, turns runs of whitespace into `-` and lowercases it. The channel is created in the caller's current company and the caller becomes its first member.
- The `channels_normalize_name` trigger applies the same normalising to every new or renamed channel name, however it is written (create, rename, convert), and refuses a name over 80 characters with `channel name is too long`, shown on web as "Channel names can be at most 80 characters." Names that were already longer stay until the channel is renamed ([p3_channels](../supabase/migrations/20261224010000_p3_channels.sql)).
- Guests cannot create channels: the RPC raises `guests cannot create channels`.
- A name is required. The web modal disables **Create** until the name has a non-space character, the RPC raises `channel name is required`, and the `channels_name_not_blank` check constraint keeps every non-DM channel's trimmed name non-empty (also for renames) ([p2_channels_search](../supabase/migrations/20261223010000_p2_channels_search.sql)).
- If the name is taken in the company, the unique index `channels_name_key` fails and the UI shows "That name is already taken."
- When a person joins a company (anyone except a guest), `add_company_member` puts them in that company's `#general` (the public channel named `general`), creating `#general` if it does not exist yet. `#general` can't be left, renamed, made private, archived or deleted: the `leave` policy, the `channels_guard_general` trigger and `delete_channel` refuse it, and the web hides those controls.

### Browsing and joining channels

- Web: **+ Browse channels** under the Channels section opens `BrowseChannels`. It lists the company's non-archived, non-DM channels with member counts ("1 member", "2 members") and topics. The search box filters by name only. **Join** inserts the user's own `channel_members` row and opens the channel (an error is shown in the modal if that fails). **Open** appears for channels you are already in. **Show archived channels** lists the archived ones instead; **View** opens one read-only without joining, and members can unarchive it from the archived banner or details.
- Web: opening a public channel you are not in (a permalink `?c=`, a search result or an archived channel) shows its history read-only with a **Join channel** button. A conversation you can't read (private, another workspace, missing) shows "This conversation isn't available".
- Mobile: `+` → **Browse channels** (`browse.tsx`). Search matches name and topic. Tapping a channel joins it (when you are not a member) and opens it.
- Only public channels can be self-joined (RLS policy "join or add"). The list query does not filter by kind, but RLS only returns private channels the user is already in.

### Starting a DM

- Web: the `+` next to **Direct messages** in the Home sidebar, or the `+` in the DMs tab header, opens **New message** (`NewDM`). Pick one or more people with `PeoplePicker` (search by display name or username). Picked people are shown as chips above the search and their rows stay highlighted with a tick; your own row is marked "(you)". **Go to conversation** calls `get_or_create_dm(p_user_ids)`. You can also pick yourself to get a self-DM.
- Web quick switcher (Ctrl/Cmd+K): typing a person's name lists them. Choosing one calls `get_or_create_dm([id])`.
- Mobile: `+` → **New message** (`new-dm.tsx`). The picker excludes yourself and allows at most 8 picks. With nobody picked, the button reads **Message yourself** and creates the self-DM. The DMs tab also lists "Start a conversation" rows for everyone you have no 1:1 DM with yet.
- `get_or_create_dm` adds the caller, de-duplicates and sorts the ids, and returns the existing DM whose member set is exactly that set in the current company. Otherwise it creates a new one.
  - More than 9 people in total raises `group DMs are limited to 9 people`.
  - Everyone must be an active member of the current company (`everyone in a DM must be in this company`).
- DM titles (`channelTitle` in both stores) are the other members' display names joined with ", ". A self-DM shows "<your name> (you)".
- Your own DM (notes to self, like Slack's and WhatsApp's "you" chat) is pinned first in **Direct messages**: the Home sidebar section (unless you starred it), the web DMs tab and the mobile DMs tab. Until you first open it there is no channel, so a stand-in "<your name> (you)" row is shown that calls `get_or_create_dm` with just your id. It can't be closed (no ×, no **Close conversation**, no long-press close on mobile), and its preview leaves out the "You:" prefix. Self-DMs are detected as a DM whose only member is you (`isSelfDm` on web).

### Converting a group DM to a private channel

Open the DM's details. When the DM has 3 or more members, **Convert to private channel** appears. On web it asks for a name with `askText`; on mobile there is an inline name field. This calls `convert_dm_to_channel(p_id, p_name)`, which changes the row's `kind` to `private` and sets the slugged name. The history and members are kept.

### Channel details

The channel header (web: the title button, which opens the About tab, or the member-faces button, which opens Members; mobile: the info icon in `c/[id].tsx`) opens Channel details. On web this is `ChannelDetails`, which docks in the right pane. On mobile it is the `details/[id].tsx` screen. It has these tabs:

| Tab | Contents |
| --- | --- |
| About | Channel name and topic (channels only; saved on blur; the name follows the same rules as creating a channel), notification level, Star/Unstar, Mute/Unmute, Convert (group DMs with 3+ members), **Close conversation** (DMs, web), Archive/Unarchive and Leave (channels only), and **Delete channel** (channels only; the channel's creator, owner and admins). On web the per-member controls (notifications, star, mute, close, archive, leave) and editing name and topic are only offered to members, not to a super admin viewing a conversation they aren't in. Mobile also has **Canvas** and **Schedule a meeting** buttons here. |
| Members | Member list with presence and status, refetched live when anyone joins or leaves. Clicking a member opens their profile. **+ Add people** opens a picker that excludes current members. On web this link appears for every non-DM channel you are in, and a failed add keeps the picker open with the error; on mobile it appears for every non-DM channel, and the channel header has a button that opens the picker directly. The channel's creator and the workspace owner and admins also get a remove button beside each person (see [Removing someone](#removing-someone)). |
| Pinned | Pinned messages, newest pin first. Click one to jump to it. |
| Files | Attachments from the last 100 messages that have files. Click one to jump to its message. |
| Integrations (web) / Hooks (mobile) | Incoming webhooks. Only shown to super admins, and only for channels. See [Integrations](integrations.md). |

### Renaming, topic and archiving

- Any member of a channel can rename it, change the topic or archive it. The RLS policy "members update channel" allows updates by any member when `kind <> 'dm'`. There is no owner or admin check.
- The topic is shown in the channel header on large screens, after the name; when space runs short the topic is cut first, so the name keeps its room. A rename shows up live in the header and in the message box's "Message #name" placeholder. The topic can also be set with `/topic` (see [Slash commands](slash-commands.md)), which truncates it to 250 characters.
- **Make private** in a public channel's details (any member, after a confirmation; not `#general`) sets `kind = 'private'`. Members and history stay; everyone else loses access. There is no way back to public in the apps, because that would open the history to the whole company.
- Archiving sets `channels.archived = true`. Web asks for confirmation before archiving; mobile asks for both archive and unarchive. An archived channel:
  - disappears from the sidebar and the quick switcher, and moves to Browse's **Show archived channels** list;
  - keeps its history readable;
  - refuses new messages: the composer is replaced by "This channel is archived…" and the "members post" RLS policy rejects inserts. Webhook posts raise `channel_archived`.
- **Delete channel** permanently removes a channel for everyone, with its messages, files, canvas, meetings and webhooks. It is offered to the person who created the channel (while they are in it, and not a guest) and the workspace owner and admins (only the owner on Free), not for `#general` or DMs, and also works on archived channels. Web asks you to type the channel name; mobile shows a confirmation. It calls `delete_channel(p_id)` ([channel_creator_deletes](../supabase/migrations/20270101020000_channel_creator_deletes.sql)), the only way to delete a channel through the API, and the audit log records `channel.deleted`. Anyone with the channel open sees "This conversation isn't available".

### Leaving

- **Leave channel** in details, or `/leave`, deletes your own `channel_members` row. Mobile asks for confirmation; web asks only for private channels (the details button, not `/leave`), since getting back in takes someone to add you. `#general` can't be left.
- The "leave" RLS policy only allows deleting your own row and only for non-DM conversations, so DMs cannot be left.
- Leaving a private channel means you need someone to add you back.

### Removing someone

- The person who created the channel (while they are in it, and not a guest) and the workspace owner and admins (only the owner on Free) can remove someone from it in the **Members** tab, after a confirmation. It calls `remove_channel_member(p_channel, p_user)` ([channel_removal_settings](../supabase/migrations/20261231090000_channel_removal_settings.sql)); the audit log records `member.removed`.
- It isn't available in DMs or `#general`, or for yourself (use **Leave channel**). The workspace owner can't be removed from private channels, nor from public ones unless they allow it.
- The owner has two settings for this on Pro, in **Admin > Members** on web and desktop (stored in `companies.permissions`; Free uses the defaults):
  - **Remove people from channels** (`remove_from_channels`): the channel's creator, owner and admins (default), or only the owner and admins.
  - **Remove the owner from public channels** (`remove_owner`): not allowed (default), or anyone who can remove people from the channel.
- The removed person's lists reload at once. A private channel becomes unavailable to them until a member adds them back; a public one they can join again. Their messages stay.

### Starring, muting and notification levels

These are per-user settings stored on the `channel_members` row and changed through `updateMembership(channelId, patch)` in the store. The local state is updated first, then the row is written.

- **Star**: the star button in the web channel header (sm screens and up), or the About tab. Starred conversations move to a **Starred** section at the top of Home.
- **Mute**: the About tab. A muted conversation:
  - is greyed out (50% opacity) in the web sidebar;
  - shows no unread badge and is not bolded;
  - is excluded from the rail, tab title, app badge and dock badge counts;
  - does not raise in-app alerts.
  Server push also skips muted members (see [Notifications](notifications.md)).
- **Notifications** (`notify`): `default`, `all`, `mentions` or `nothing` (shown as Off). `default` means every message in DMs and only mentions in channels. The level decides whether a new message raises a toast or system notification. It does not change unread counts.

### Mark unread

From a message's menu (web: `⋯` → **Mark unread**; mobile: long-press → **Mark unread**, not offered inside threads). This moves your read cursor (`channel_members.last_read_at`) to 1 ms before that message's `created_at` and reloads the counts.

- On web the store also sets `heldRead` to that conversation, so the automatic "mark read while visible" is skipped until you navigate to another conversation or view. The open conversation shows the "New" line from that message straight away (it follows the cursor whenever it moves back).
- Mobile has no such hold: the cursor stays where you put it until the conversation's effect runs again, which happens when a new message arrives or you reopen the conversation.

## Sidebar and rail (web and desktop)

`Chat.tsx` lays out the screen as a top bar, a **rail**, a **sidebar**, the main pane and an optional right pane. On phones-sized web layouts the rail becomes a bottom tab bar and one pane shows at a time.

On web and desktop, the top-bar sidebar button hides or restores the conversations sidebar; the app rail remains visible. The sidebar can be resized from 220 to 480 pixels (with the upper bound reduced when needed to preserve space for the main pane) by dragging its right edge or focusing that edge and using the arrow keys. Its width is saved on the device. It starts expanded on each page load. The control is hidden on phones, where the existing one-pane navigation is used.

### Rail (`Rail`)

| Button | What it does | Badge |
| --- | --- | --- |
| Company logo | Same as Home | none |
| Home | Sidebar shows the Home list | white dot if any unmuted, non-archived channel (not DM) has unread messages |
| DMs | Sidebar shows `DmList` | total unread messages across unmuted DMs |
| Activity | Sidebar shows `ActivityList` | channel mentions + followed-thread mentions + unread task notifications |
| Tasks, Saved, Reminders | Open those views in the main pane | none |
| Tracker | Shown to admins when the plan has `employee_tracking`, or to a tracked member | none |
| Admin | Shown to owners and admins | none |

Clicking Home always closes whatever view fills the main pane and returns to the conversation.

The rail also drives the desktop app's taskbar/dock badge through `window.workchime.badge(count, dot)`. The count is DM unread plus mentions; the dot means other unread channels. The badge is cleared on unmount.

### Home sidebar (`Sidebar`, tab `home`)

From top to bottom:

1. `CompanySwitcher`.
2. **Threads**, with a badge: thread mentions (green) or the number of followed threads with new replies (grey).
3. **Meetings**, with a **Live** badge while a meeting you are invited to is running.
4. **Members**.
5. **Super admin** (super admins only).
6. A one-time **Enable notifications** banner, shown while browser notification permission is `default`. Dismissing it is remembered in `localStorage` (`tm-notif-dismissed`).
7. **Starred**: all starred, non-archived conversations.
8. **Projects** (from `SidebarProjects`, see [Projects and tasks](projects-and-tasks.md)).
9. **Channels**: sorted by name. The `+` creates a channel; **+ Browse channels** sits at the bottom.
10. **Direct messages**: sorted by the latest preview time, newest first.

Sections can be collapsed. A collapsed section still lists the open conversation and those with something new (unread messages or followed-thread replies unless muted, and mentions always), as in Slack. The collapsed state is component state only and is not persisted.

### Closing a DM

Hovering a DM in the sidebar or the DMs tab (or tabbing to it) shows an **×** in place of its badge; the About tab of its details has **Close conversation** too. Closing hides the DM for you only, by setting `channel_members.hidden_at` to the time of its latest message ([p3_channels](../supabase/migrations/20261224010000_p3_channels.sql)). It doesn't leave the DM or mark it read, but its unread messages from before it was closed no longer count toward the rail's DM badge. It comes back by itself when a newer message arrives, and opening it again (New message, the quick switcher, a profile, a link) clears `hidden_at`. Closing the open DM also closes it in the main pane. Mobile doesn't hide closed DMs yet.

Each sidebar `Item` shows:

- an icon: a channel-kind icon, an avatar with presence for a 1:1 DM, or a member-count tile for a group DM;
- the DM partner's in-call icon and status emoji;
- for DMs, an **×** on hover that closes the conversation (see [Closing a DM](#closing-a-dm));
- a phone icon with a count while a call is running there;
- a pencil when its message box holds unsent text (a [draft](messaging.md#drafts)) and nothing is unread there (not on the open conversation);
- a blue dot when followed threads in it have new replies but the channel itself has nothing unread;
- a badge: green with the mention count when there are mentions, otherwise grey with the unread count (hidden when muted).

The name is bold when there is anything unread and the item is not active or muted.

### DMs tab (`DmList`)

Lists every non-archived DM you haven't closed, newest activity first. Each row shows the avatar (or member count), the title, the time of the last message (or its day if not today), a "You: " prefix on your own last message, and a green unread badge. A DM with a [draft](messaging.md#drafts) (other than the open one) shows "**Draft:** <text>" in place of the last message.

### Activity tab (`ActivityList`)

A single timeline, newest first, that merges two sources:

- Messages that mention you directly, or contain `@everyone` or `@here`. The query returns the latest 50, not deleted, not your own, and only those in conversations you are a member of.
- Saved notifications such as task assignments (see [Notifications](notifications.md)).

The list refetches whenever the total mention count changes. **Mark all read** marks the notifications read. Mention rows are not marked.

### Quick switcher

Ctrl/Cmd+K, or the conversations button next to the search box (desktop widths), opens `QuickSwitcher`. It lists your non-archived conversations whose title contains the text, most unread first. When there is text, people are listed too. At most 12 results show. Use the arrow keys and Enter to choose; Escape closes it.

**Alt+Up/Down** opens the previous/next conversation in the order the sidebar (or the DMs tab) shows them right now: rows hidden by a collapsed section and closed DMs are skipped, as on screen. It reads the sidebar's rows (`data-conversation`) rather than recomputing the order. **Esc** marks the open conversation read and clears its "New" line. See [Messaging](messaging.md) for the other keys.

### Tab title

`document.title` becomes `(<mentions>) Workchime` when there are mentions, `• Workchime` when anything is unread, and plain otherwise. Muted conversations are ignored.

## Mobile organisation

- **Home tab** (`(tabs)/index.tsx`):
  - a search bar that opens `/search`;
  - shortcuts: Threads (with a total thread-unread badge), Saved, Reminders, Meetings, Projects, My tasks;
  - sections **Starred** and **Channels** (sorted by name) and **Direct messages** (sorted by recency and capped at 15).
  - Pull to refresh calls `reload()`. The header `+` opens New message / Create a channel / Browse channels.
- **DMs tab** (`(tabs)/dms.tsx`): every DM you are in, sorted by recency, with previews. Below them is "Start a conversation" with everyone you have no 1:1 DM with. This list does not filter archived DMs.
- **Activity tab** badge: mentions in unmuted channels (DMs excluded) + thread mentions + unread notifications. The **DMs tab** badge is the number of unmuted DMs with unread messages, not the message count.
- `ConversationRow` bolds the title when there are unread messages (and the conversation is not muted). The badge shows the unread count for DMs and the mention count for channels.
- The app icon badge (`Notifications.setBadgeCountAsync`) is unread DM messages + channel mentions + thread mentions, excluding muted conversations.

## Reporting and blocking

Migration: `20261228000000_account_deletion_reports_blocks.sql`. Web and desktop: [Safety.tsx](../src/components/chat/Safety.tsx). Mobile: [safety.ts](../mobile/lib/safety.ts), [report.tsx](../mobile/app/report.tsx), [Reports.tsx](../mobile/components/Reports.tsx).

- **Report** a message from its menu, or a person from their profile, with a reason and optional details (`report_content`, at most 20 an hour). The report keeps a copy of the message text. The company's admins see it on the Admin page and super admins see every company's (`list_reports`, `resolve_report`). Admins don't see reports about themselves; super admins do.
- **Block** a person from their profile (`user_blocks`, private to the blocker). Their messages collapse to "Message from someone you blocked" with a **Show** link, and they no longer count as unread, notify or ring. Neither side can post in their 1:1 DM (trigger `messages_guard_blocked_dm`). Group conversations keep working. The blocked person isn't told, but does see that a DM can't be sent.

## Unread state, mentions and read cursors

### Read cursor model

Each `channel_members` row has `last_read_at`. A message counts as unread for a user when all of these hold:

- it is top level, or a thread reply also sent to the channel (`also_in_channel`);
- it is not deleted;
- it is newer than `last_read_at`;
- it is not the user's own message (bot messages always count, even when posted under the user's id, such as reminders and webhook posts).

`unread_counts()` returns, per conversation the caller is in, `unread` (all such messages) and `mentions`. A message counts as a mention when it is in a DM, mentions the caller in `messages.mentions`, or contains `@everyone` / `@here`.

### Marking read

- Web: `ChannelView` calls `markRead(channelId)` on mount, whenever the message count changes, and when the tab becomes visible. It updates `last_read_at` to now, unless the conversation is held by Mark unread.
- Mobile: `Conversation` calls `setOpen(channelId)` and `markRead` while the screen is mounted. `setOpen` stops the realtime handler from counting new messages in the open conversation as unread.

### Live updates (web `store.tsx`)

`ChatProvider.reload()` loads, in parallel:

- profiles;
- your `channel_members` rows;
- `unread_counts()`;
- `channel_previews()`, which returns the last visible message per conversation;
- companies, `company_directory()`, `is_super_admin()` and plans;
- `thread_unreads()`.

It then loads the current company's channels (all of them for super admins, otherwise only those you are in) and the member lists of DMs. Only the current company's conversations are kept.

The `global` realtime channel then keeps this state current:

- **messages INSERT**: updates the preview. For other people's messages in a conversation that is not the visible active one, it increments `unread` (and `mentions` for DMs and mentions of you) and may raise a toast or system notification according to mute, `notify` and DND. Thread replies go to `onThreadReply`.
- **messages UPDATE**: refreshes the preview text when the previewed message is edited. When it is deleted, it refetches `channel_previews`.
- **channel_members** (your rows) and **company_members** changes trigger a full `reload()`. Your row being deleted (someone removed you) is matched in the client, since realtime can't filter deletions.
- **channels DELETE** reloads the lists when the deleted channel was one of yours.
- **channels UPDATE** (rename, topic, archive) and **profiles** changes are merged in place.

Mobile `lib/store.tsx` does the same, minus notifications. It also reloads when the app returns to the foreground.

### Thread unreads

A thread is *followed* by its author, everyone who replied in it, everyone mentioned in it, and all channel members once a reply says `@everyone` (`follows_thread`). `thread_unreads()` returns per followed thread in the current workspace:

- the replies newer than your `thread_reads.last_read_at`. Without a thread cursor, it falls back to your own last post in the thread;
- how many of those replies mention you.

Opening a thread calls `markThreadRead`, which upserts `thread_reads`. Followed-thread replies light up the channel item (blue dot), the Threads nav badge and the "N new" pills. See [Messaging](messaging.md#threads).

### Seen-by avatars and "New" divider (web)

- `ChannelView` loads every member's `last_read_at` for the open conversation and subscribes to `channel_members` changes (`members:<id>` realtime channel). Each other member's avatar is drawn under the latest message they have read, up to 6 avatars plus "+N". It is not drawn under that member's own message.
- The green **New** divider sits above the first message from someone else that is newer than your `last_read_at` as it was when the conversation opened. Mobile shows a red **New** divider using the same rule.

## Data model

| Table / function | Purpose | Defined in (latest) |
| --- | --- | --- |
| `channels` (`id, name, topic, kind, created_by, archived, company_id, created_at`) | Conversations | [phase1_core_messaging](../supabase/migrations/20261102000000_phase1_core_messaging.sql), `company_id` in [phase4_companies](../supabase/migrations/20261102050000_phase4_companies.sql) |
| `channels_name_key` unique index on `(company_id, lower(name)) where kind <> 'dm'` | Unique names per company | [phase4_companies](../supabase/migrations/20261102050000_phase4_companies.sql) |
| `channel_members` (`channel_id, user_id, last_read_at, muted, joined_at, starred, notify, hidden_at`) | Membership plus per-user read cursor and preferences (`hidden_at`: when a DM was closed) | [phase1_core_messaging](../supabase/migrations/20261102000000_phase1_core_messaging.sql), `starred`/`notify` in [phase1_complete](../supabase/migrations/20261102010000_phase1_complete.sql), `hidden_at` in [p3_channels](../supabase/migrations/20261224010000_p3_channels.sql) |
| `channels_normalize_name` trigger (`normalize_channel_name`) | Trims, lowercases and hyphenates new and renamed channel names; refuses more than 80 characters | [p3_channels](../supabase/migrations/20261224010000_p3_channels.sql) |
| `thread_reads` (`user_id, message_id, last_read_at`) | Per-thread read cursor; RLS: own rows only | [thread_unreads](../supabase/migrations/20261102030000_thread_unreads.sql) |
| `is_member(cid)` | Caller is in the channel **and** an active member of its company | [phase4_companies](../supabase/migrations/20261102050000_phase4_companies.sql) |
| `can_read(cid)` | Public channel for a non-guest company member, or `is_member`, or a super admin viewing that company | [super_admin](../supabase/migrations/20261104000000_super_admin.sql) |
| `create_channel(p_name, p_kind, p_topic)` | Create a channel in the current company and join it; refuses guests | [phase4_companies](../supabase/migrations/20261102050000_phase4_companies.sql) |
| `get_or_create_dm(p_user_ids uuid[])` | Find or create the DM for an exact member set (max 9, all in the current company) | [phase4_companies](../supabase/migrations/20261102050000_phase4_companies.sql) |
| `convert_dm_to_channel(p_id, p_name)` | Group DM (3+ members) becomes a private channel | [phase1_complete](../supabase/migrations/20261102010000_phase1_complete.sql) |
| `unread_counts()` | Unread and mention counts per conversation | [phase1_complete](../supabase/migrations/20261102010000_phase1_complete.sql) |
| `channel_previews()` | Last visible message per conversation | [phase1_complete](../supabase/migrations/20261102010000_phase1_complete.sql) |
| `follows_thread(p_id)`, `thread_unreads()`, `my_threads()` | Followed threads and their unread replies | [thread_unreads](../supabase/migrations/20261102030000_thread_unreads.sql) |
| `switch_company(p_company)` | Changes `profiles.current_company_id`; the client then reloads everything | [phase4_companies](../supabase/migrations/20261102050000_phase4_companies.sql) |

### RLS on `channels` and `channel_members`

| Policy | Rule |
| --- | --- |
| channels "channels readable" (select) | `can_read(id)` |
| channels "members update channel" (update) | `is_member(id) and kind <> 'dm'` |
| channel_members "members readable" (select) | `can_read(channel_id)` |
| channel_members "join or add" (insert) | Either you add yourself to a public channel of a company where you are owner/admin/member, or you are a member of a non-DM channel and the added user is an active member of its company ([phase4_companies](../supabase/migrations/20261102050000_phase4_companies.sql)) |
| channel_members "own membership update" (update) | `user_id = auth.uid()` |
| channel_members "leave" (delete) | Your own row, non-DM only, never `#general` ([p2_channels_search](../supabase/migrations/20261223010000_p2_channels_search.sql)) |

There are no insert or delete policies on `channels`. Channels are created only through the security-definer RPCs.

### Triggers that fire on these tables

- Audit triggers record channel created, renamed, archived and unarchived, and member added and removed ([phase3_platform](../supabase/migrations/20261102040000_phase3_platform.sql)). DMs are skipped for channel events. See [Admin console](admin-console.md).
- Outgoing Events API triggers send `channel.created` and `member.joined` (DMs excluded) ([phase3_platform](../supabase/migrations/20261102040000_phase3_platform.sql)). See [Integrations](integrations.md).
- The workflow trigger `channel_members_workflows` runs `member_joined` workflows ([phase3_platform](../supabase/migrations/20261102040000_phase3_platform.sql)).

### Realtime

`channels`, `channel_members`, `messages` and `reactions` are in the `supabase_realtime` publication ([phase1_core_messaging](../supabase/migrations/20261102000000_phase1_core_messaging.sql)). `profiles` was added in [phase1_complete](../supabase/migrations/20261102010000_phase1_complete.sql). Presence uses the `online` channel, with each user's `away` flag set when the tab is hidden or the app is in the background.

## Platform differences

| Behaviour | Web / desktop | Mobile |
| --- | --- | --- |
| Browse search | Name only | Name and topic |
| New DM picker | Can pick yourself; no client limit (server limit 9) | Excludes you, max 8 picks; empty selection means self-DM |
| Add people (Members tab) | Channels you are in | Any non-DM channel, plus a header button in channels you are in |
| Leave confirmation | No | Yes |
| Archive confirmation | Archive only | Archive and unarchive |
| Mark unread hold | Held until you navigate away | Not held |
| DM list | Hides archived DMs | DMs tab does not filter archived |
| Seen-by avatars | Yes | No |
| Quick switcher | Ctrl/Cmd+K | Search screen jump list |
| Sidebar collapse, Activity feed | Yes | Activity is its own tab |

## Code map

- [Chat.tsx](../src/components/chat/Chat.tsx): layout, top bar, `Rail`, `Sidebar`, `DmList`, `ActivityList`, `Item`, badges, toasts.
- [store.tsx](../src/components/chat/store.tsx): `ChatProvider`. Loads conversations and counts, global realtime, presence, `markRead`/`markUnread`/`markThreadRead`, `updateMembership`, `channelTitle`, tab-title badge.
- [ChannelView.tsx](../src/components/chat/ChannelView.tsx): channel header (star, details, members), mark-read effect, seen-by avatars, "New" divider, archived and super-admin banners.
- [Modals.tsx](../src/components/chat/Modals.tsx): `CreateChannel`, `BrowseChannels`, `PeoplePicker`, `NewDM`, `ChannelDetails` (About, Members, Pinned, Files, Integrations).
- [Views.tsx](../src/components/chat/Views.tsx): `QuickSwitcher`, `MobileBack`, `ThreadsView`.
- [commands.ts](../src/components/chat/commands.ts): `/topic`, `/invite`, `/leave` (see [Slash commands](slash-commands.md)).
- [mobile/lib/store.tsx](../mobile/lib/store.tsx): mobile equivalent of the web store.
- [mobile/app/(tabs)/_layout.tsx](<../mobile/app/(tabs)/_layout.tsx>): tabs, badges, the `+` menu.
- [mobile/app/(tabs)/index.tsx](<../mobile/app/(tabs)/index.tsx>): Home list and shortcuts.
- [mobile/app/(tabs)/dms.tsx](<../mobile/app/(tabs)/dms.tsx>): DM list and "Start a conversation".
- [mobile/app/browse.tsx](../mobile/app/browse.tsx), [new-channel.tsx](../mobile/app/new-channel.tsx), [new-dm.tsx](../mobile/app/new-dm.tsx): browse, create, new DM.
- [mobile/app/details/[id].tsx](<../mobile/app/details/[id].tsx>): channel details.
- [mobile/app/c/[id].tsx](<../mobile/app/c/[id].tsx>): conversation screen header (call, details).
- [mobile/components/ConversationRow.tsx](../mobile/components/ConversationRow.tsx): list row with bold and badge.

## Limitations and notes

- **Channel permissions are flat.** Any channel member can rename, re-topic, archive or unarchive a channel. Any member can add others to a private channel. There is no channel owner role, but the creator can remove people and delete the channel. Otherwise, deleting a channel is limited to the workspace owner and admins. `channels_guard_general` keeps members from changing a channel's `created_by` or `company_id`.
- **Removing is for the creator and admins.** Other members can add people to a channel but not remove them. Company removal (`remove_member`) removes a user from all the company's non-DM channels.
- **Section collapse is not persisted** on web, and the order within sections is fixed (by name for channels, by recency for DMs).
- **The `/topic` command reports success for non-members.** A super admin viewing a channel they are not in gets "Topic updated" even though RLS updated no rows.
- **Super admins see more.** `can_read` lets them read every conversation of the current company. The client loads all of that company's channels for them, but the sidebar only lists conversations they are a member of. Opening one they are not in shows a read-only banner.
- **Group DM size is checked differently.** The web picker has no client-side cap. Selecting more than 8 other people fails on the server with `group DMs are limited to 9 people`.
- **Mobile's realtime mention counter differs from the web.** It only increments `mentions` for direct and @everyone/@here mentions, not for DMs. The next `reload()` corrects it from `unread_counts()`.
