# Messaging

Messaging covers posting messages in channels and DMs, plus everything around a single message: formatting, edits and deletes, reactions, mentions, threads, attachments, link previews, typing indicators, drafts, saved items, reminders and search. The web/desktop client uses a Tiptap rich-text composer, and the mobile app has a native composer. Both store the same Slack-style "mrkdwn" text in `messages.body`. For conversations themselves, see [Channels and DMs](channels-and-dms.md).

## What users can do

### Composing (web)
- **Enter** sends. **Shift+Enter** inserts a new line, continues a list or exits an empty list item or quote. Inside a code block, Enter is a new line and **Ctrl/Cmd+Enter** sends.
- The toolbar has: attach files (also drag-and-drop or paste), show/hide the formatting bar (remembered in `localStorage` key `tm:formatbar`), emoji picker, insert `@`, [AI rewrite](ai-features.md), record a video or audio clip ([Clips](clips.md)), and Send.
- Formatting bar and shortcuts: Bold (Mod+B), Italic (Mod+I), Strike (Mod+Shift+X), Code (Mod+Shift+C), Quote (Mod+Shift+9), Link (Mod+Shift+U, opens a link form), numbered list (Mod+Shift+7), bulleted list (Mod+Shift+8), code block. Typing `*x*`, `_x_` or `~x~` converts to formatting as you type or paste.
- The link form only accepts a web address: `http(s)://` anything, or a bare domain such as `example.com/page` (a dot and a real-looking top-level domain, `localhost` or an IP address), which gets `https://` in front. Anything else shows "Enter a web address" and isn't saved.
- **Up** in an empty message box edits your newest message in that conversation (or in the open thread, from the thread's box). Call logs are skipped. Esc or saving returns to the message box.
- The box and messages use `dir="auto"`, so right-to-left text (Arabic, Hebrew, Persian) reads right to left with its punctuation in place.
- Typing `/` opens the [slash command](slash-commands.md) picker.
- In a thread composer there is a checkbox **"Also send to #channel"** (or "Also send as direct message"), which sets `also_in_channel` so the reply also appears in the main timeline.

### Formatting syntax
Stored text uses these rules ([format.ts](../src/lib/format.ts), mirrored natively in [Body.tsx](../mobile/components/Body.tsx)):

| Syntax | Result |
|---|---|
| `*bold*` `_italic_` `~strike~` | Emphasis (must follow a line start, a space or another marker) |
| `` `code` `` and ```` ```block``` ```` | Inline code / code block |
| `> text` | Quote |
| `- item`, `1. item` (indent to nest) | Bulleted / numbered lists |
| `[text](https://...)`, bare `http(s)://` URLs | Links (open in a new tab) |
| `@username`, `@everyone`, `@here` | Mention chip with avatar and full name for known users (hover shows the username, clicking opens their profile) |
| `#channel-name` | Channel reference, only for channels the viewer knows |

All input is HTML-escaped before markup is added, so the rendered HTML is safe to inject. Messages that carry Block Kit `blocks` (posted by webhooks) render the blocks instead of the text. See [Integrations](integrations.md).

### Mentions
- Typing `@` opens suggestions: `@everyone` ("Notify everyone in this channel", not offered in DMs) and then up to 6 people whose **username or full name** contains the query. Picking one inserts the full name, which sending turns back into `@username`. If two people have the same name, the list shows usernames and inserts the username instead (`mentionText`). Editing a message shows names too (`nameMentions`). `@channel` is the old name of `@everyone`: it is no longer suggested but still works.
- People often type a full name without picking it from the list. Before sending, `resolveMentions` rewrites `@Full Name` (case-insensitive, at a word boundary, longest name first) to `@username`, and collects the mentioned user ids into `messages.mentions` (your own id is excluded). A trailing `.` or `-` is treated as punctuation unless it is part of a real username.
- If a mentioned person is not a member of the channel, the sender sees a private notice: "X isn't in #name, so they weren't notified."
- Mentions drive notifications and thread following ([Notifications](notifications.md)).

### Edit, delete, pin, other actions
Hovering or focusing a message (web), right-clicking it, long-pressing it or tapping its "⋯" button (touch screens), or long-pressing it (mobile) offers the actions below. On the web the menu and reaction picker float over the page and flip above the message when there is no room below.
- Quick reactions (👍 ✅ 😂 on hover, plus a full picker), **Save for later**, reply in thread.
- **Copy link** (`/?c=<channel>&m=<id>`; thread replies link to their parent unless also sent to the channel), **Mark unread**, **Pin/Unpin** (any member, through the `toggle_pin` RPC). Mobile also has **Copy text**.
- Own messages only: **Edit** (inline rich editor; Esc cancels, Enter saves; sets `edited_at` and shows "(edited)", whose tooltip has the edit time). Emptying a message with files removes only its text. Emptying one without files turns Save into **Delete**, which asks before deleting the message; cancelling goes back to editing. A failed save shows an alert. Call-log messages cannot be edited. **Delete** asks for confirmation, then soft-deletes: `deleted_at` is set, and `body` and `attachments` are cleared. The message then shows "This message was deleted."

### Reactions
Clicking an emoji toggles your reaction. Reactions are grouped by emoji with the list of reactors, in the order each emoji was first used on the message (`reactions.created_at`), so toggling one never moves the pills. They are applied optimistically and synced through realtime.

### Times
A message shows its time; hovering it (or the hover time of a grouped message) shows the full date and time. "Last reply" under a thread parent includes the day when it wasn't today.

### Threads
- Replying to a message opens the thread panel (web: right-hand side panel; mobile: `t/` screen). The parent shows "N replies" with the unread count.
- `reply_count` and `last_reply_at` on the parent are kept up to date by the `bump_reply_count` trigger on insert, and recounted from the live replies by `reply_deleted` when a reply is deleted or restored ([p2_messaging](../supabase/migrations/20261223020000_p2_messaging.sql)).
- **Following:** you follow a thread if you wrote the parent, replied to it, or are mentioned in it (`follows_thread`). The **Threads** view lists up to 50 followed threads in the current workspace that have replies (`my_threads`). The list and its unread badge never include other workspaces ([threads_per_workspace](../supabase/migrations/20261231040000_threads_per_workspace.sql)).
- **Thread unreads:** `thread_unreads()` counts replies from others (or bots) that are newer than your `thread_reads.last_read_at`. Without a read cursor, it counts replies newer than your own last post in the thread. The thread panel marks the thread read whenever it is visible. `thread_reads` is in the Realtime publication, so the badge also clears in the user's other tabs and devices. The panel also has a [Summarize](ai-features.md) button.
- The thread composer is hidden if the parent message is deleted or you are not a member.

### Attachments

| Plan | Max file size | Company storage |
|---|---|---|
| Free | 10 MB | 5 GB |
| Pro | 1 GB | 100 GB per paid seat |

(Values from the seed in [20261104010000_plans.sql](../supabase/migrations/20261104010000_plans.sql). See [Plans and billing](plans-and-billing.md).)
- The web composer refuses a file over `plan.max_file_bytes` as soon as it is added (and again at Send), naming the file and the limit; a dropped folder or an empty file is refused too. Pending files show as chips (a preview for images and clips, the full name on hover) with their own ×. In a message, a file card shows the extension (or a clip icon when the name has none), the size and a download icon, and never gets wider than the message.
- The client checks `plan.max_file_bytes` before uploading, and the `attachments_size_limit` trigger on `storage.objects` enforces it in the database ([p2_files_notifications](../supabase/migrations/20261223030000_p2_files_notifications.sql)). The bucket itself allows 1 GB for everyone.
- Uploads go to the private `attachments` bucket at `<channel_id>/<uuid>/<filename>`. Uploads are refused once the company's storage is used up (`can_upload`), and the client turns that RLS error into a readable message.
- Each attachment is stored in `messages.attachments` as `{name, path, size, type}`, plus clip metadata (`duration`, `peaks`) for recordings. The files are displayed through signed URLs valid for 1 hour, cached per path until 5 minutes before they expire; media that fails to load is signed again, and Download (file cards and the image viewer) always signs a fresh link that saves the file.
- Mobile can pick images and videos from the library, take a photo or video (max 300 s), or pick documents.

### Link previews (unfurls)
The first `http(s)` URL in a message is unfurled through `GET /api/unfurl` (title, description, image, site). On the web, results are cached per URL in memory.

### Typing indicator and presence
- Typing is a Supabase **broadcast** on the channel `typing:<channelId>` (event `typing`, payload `{ user }`, plus `thread: <parent id>` when typing a thread reply). It is sent at most once every 2.5 s, shown for 4 s, and cleared once that person's message arrives. It is displayed as "X is typing" or "X, Y are typing", under the conversation's messages and under a thread's replies (web thread panel and mobile thread screen). Each place only shows its own: a thread's keystrokes don't show in the channel, and payloads without `thread` (older clients) count as the channel's.
- The conversation and a thread open beside it share the one room: [typing.tsx](../src/components/chat/typing.tsx) on the web and [mobile/lib/typing.ts](../mobile/lib/typing.ts) join it per view and remove it when the last view leaves.
- Online/away presence is handled by the chat store. See [Companies and members](companies-and-members.md).

### Drafts
Unsent text is saved per person, conversation and thread under the key `tm:draft:<userId>:<channelId>:<parentId|''>` ([drafts.ts](../src/components/chat/drafts.ts) on the web). The user id keeps one person's drafts from showing to the next person who signs in on the same browser or device. The web uses `localStorage` and mobile uses `AsyncStorage`. The draft is removed when the composer is emptied or the message is sent. Attachments are not kept in drafts. Drafts saved under the older unscoped key `tm:draft:<channelId>:<parentId|''>` can't be told apart by person: the web deletes them on load, and mobile no longer reads them.

On the web, a conversation whose own message box (not a thread's) has a draft shows a pencil in the sidebar, and in the DMs tab its preview reads "**Draft:** <text>", as in Slack. Other tabs' typing updates this through the `storage` event.

### Saved items
The bookmark action toggles a row in `saved_items`. The **Saved** view (web) and `saved` screen (mobile) list the messages saved in the current workspace. Saved ids are loaded once into a module-level store that all message rows share. On the web, a saved message that was deleted (and has no replies), or that can no longer be read, shows as "This message was deleted." / "This message is no longer available." with a **Remove** button, since there is no message row left to unsave it from.

### Reminders
- Created with `/remind` ([Slash commands](slash-commands.md)), or on the web from the form at the top of the **Reminders** view (text, and "In 20 minutes", "In 1 hour", "In 3 hours", "Tomorrow at 9:00", "Next week" (Monday 9:00) or a picked date and time).
- The **Reminders** view (web) and `reminders` screen (mobile) list upcoming and done reminders, and reminders can be deleted there. On the web, the text shows without its mrkdwn markers, times read "Today at …", "Tomorrow at …" or the full day (with the year when it isn't this year), and each upcoming reminder has **Complete** (sets `done_at`, so it never fires) and **Snooze…**; a done one has **Remind again…**. Snoozing sets a new `remind_at` and clears `done_at`, so it fires again at the new time.
- `fire_reminders()` posts "⏰ Reminder: <text>" with `bot_name = 'Reminders'` into the user's self-DM (creating it if needed) and sets `done_at`. It runs every minute through `pg_cron` when that extension is available, and every signed-in client also calls it every 30 s for its own reminders.

### Search
Opened from the search box (Ctrl/Cmd+G focuses it; the chip in the box shows that shortcut). It returns the 50 newest matches (Postgres full-text search on the `fts` column with the `simple` config), skipping deleted messages. RLS and the plan's history window apply. Results come from the current workspace only, and only from the channels and DMs you are in. `in:#channel` also searches a public channel you have not joined (opening a result shows it read-only with a **Join channel** button). Super admins search every conversation of the company they opened.

While you type, the web search box ([SearchBox.tsx](../src/components/chat/SearchBox.tsx)) lists up to 4 matching conversations, 4 people and the 5 newest matching messages (from two characters, after a 250 ms pause). `@name` lists people and `#name` channels. Arrow keys pick a row, Enter opens it (the first row is the full results page) and Esc closes the list. Mobile shows matching conversations, people and messages on the search screen as you type.

On the web, the words are turned into a `to_tsquery` (`searchQuery` in [search.ts](../src/lib/search.ts)):

- Every word is a prefix and all words are required: `check list` finds "checklist items". Text splits on anything but letters, digits and `_`, so `re-test` searches for `re` and `test`.
- `"exact phrase"`: those words next to each other, in that order (whole words).
- `-word`: leaves out messages containing that whole word.
- `OR` is not supported; it is searched as a word.

| Modifier | Meaning |
|---|---|
| `from:@user` | Author by username (people in the current workspace) |
| `in:#channel` | Channel by name, including public channels you have not joined. DMs have no name and can't be picked. |
| `before:` / `after:` / `on:YYYY-MM-DD` | Date filters on your local calendar day (`before:` ends at the start of that day; `after:` starts the next day) |
| `has:file` / `has:link` / `has:pin` | Has attachments / body contains `http` / pinned |
| `is:thread` | Thread replies only |

While the web results page is open it listens for message updates: when a shown result is edited or deleted, or a message is edited to contain a searched word, the search runs again (once per burst of edits), so results don't keep old text. On phones each result shows a short date ("3:04 PM", "Dec 21") so the author, conversation and time fit on one line; the full date is in the tooltip.

The web results page has toggle chips for `has:link`, `has:file`, `has:pin` and `is:thread`. Mobile has its own parser in [search.tsx](../mobile/app/search.tsx), which still uses `websearch` syntax (whole words, so no prefix matching), UTC dates, does not limit results to the current workspace, and resolves `in:` only against conversations you are in.

## How it works
- **Loading:** `useMessages(channelId, parentId)` loads pages of 50 top-level messages (`parent_id is null or also_in_channel`) and older pages on demand. For a thread it loads the parent plus all replies. Reactions are fetched for each page.
- **Scrolling (web):** the list stays at the bottom while you are there, including while images and previews load (a `ResizeObserver` on the list's content). Only a new message of your own pulls you down from further up; edits, reactions and deletions never move the list. Scrolled up, a "N new messages" / "Jump to latest" button appears; jumping keeps following the bottom while the list grows on the way down, until you scroll yourself.
- **Keyboard (web):** the message list is one tab stop (`role="feed"`, each message an `article` labelled with its author and full date). Up/Down/Home/End move between messages, Enter moves into the focused message's actions, Tab past its last control and Esc go to the message box. Each conversation also has a "Skip to message box" link.
- **Other shortcuts (web):** Ctrl/Cmd+K quick switcher; Ctrl/Cmd+G search box; **Alt+Up/Down** previous/next conversation in the order the sidebar lists them (a collapsed section's hidden rows and closed DMs are skipped); **Esc** marks the open conversation read and clears its "New" line (not while a dialog is open, or when the key closed something else); **Up** in an empty message box edits your last message.
- **Screen readers (web):** new messages from others are announced through a polite `role="status"` region next to the list ("Name: text", or "N new messages" for a batch); older pages loading are not read out. The message box is a labelled textbox ("Message #general", "Reply…", "Edit message"); the mention list is a `listbox`; reaction pills say who reacted and whether you did (`aria-pressed`).
- **Realtime:** the channel `msgs:<channelId>:<parentId|root>:<n>` subscribes to INSERT/UPDATE on `messages` and INSERT on `reactions` filtered by `channel_id`, and to DELETE on `reactions` (unfiltered). Edits and soft-deletes arrive as UPDATEs.
- **Sending (web):** convert the editor content to mrkdwn (`toMrkdwn`) → run a slash command if the text is one → check sizes and upload files → `resolveMentions` → `insert` into `messages` → clear the draft. Mobile follows the same steps in [mobile/components/Composer.tsx](../mobile/components/Composer.tsx).
- **History limit:** the restrictive RLS policy `plan history` (`in_history`) hides messages older than the plan's `history_days` (90 on Free). `apply_retention()` deletes unpinned messages after `purge_days` or the company's custom retention.

## Data model

| Object | Purpose | Defined in |
|---|---|---|
| `messages` | `id, channel_id, user_id, parent_id, body, attachments jsonb, mentions uuid[], reply_count, last_reply_at, edited_at, deleted_at, created_at` | [phase1_core_messaging](../supabase/migrations/20261102000000_phase1_core_messaging.sql) |
| `messages` (added) | `pinned_at, pinned_by, also_in_channel, bot_name, fts` (generated tsvector, GIN index) | [phase1_complete](../supabase/migrations/20261102010000_phase1_complete.sql) |
| `messages.blocks` | Block Kit JSON array | [phase3_platform](../supabase/migrations/20261102040000_phase3_platform.sql) |
| `reactions` | PK `(message_id, user_id, emoji)`, `channel_id`, replica identity full | phase1_core_messaging |
| `saved_items` | PK `(user_id, message_id)`, policy `own saved` | phase1_complete |
| `reminders` | `text` (1-1000 chars), `remind_at`, `done_at`, policy `own reminders` | [phase2_collaboration](../supabase/migrations/20261102020000_phase2_collaboration.sql) |
| `thread_reads` | PK `(user_id, message_id)`, `last_read_at` | [thread_unreads](../supabase/migrations/20261102030000_thread_unreads.sql) |
| Storage `attachments` | Private bucket, 1 GB per file | phase1_core_messaging, [plans](../supabase/migrations/20261104010000_plans.sql) |

Policies on `messages`: `messages readable` (`can_read`), `members post` (own `user_id`, no `bot_name`, member, channel not archived), `edit own` (update own rows), and the restrictive `plan history`. Reactions: readable to readers, insert own, delete own. Storage: `members upload` (member and `can_upload`), `readers download` (`can_read`).

RPCs and triggers: `bump_reply_count` (trigger), `toggle_pin`, `my_threads`, `follows_thread`, `thread_unreads`, `fire_reminders`, `storage_used`, `can_upload`, `in_history`, `apply_retention`. Realtime publication includes `messages` and `reactions`.

## API routes

| Method / path | Auth | Request | Response |
|---|---|---|---|
| `GET /api/unfurl?url=` | None | `url` (http/https) | `{ title, description (≤300 chars), image, site }` with `cache-control: public, max-age=86400`; `null` when there is no title or the page is not HTML; 400 for invalid or private addresses |

The unfurl route resolves the hostname and refuses loopback, private, link-local and CGNAT addresses (an SSRF guard). It uses a 4 s timeout, sends the user agent `<APP_NAME>Bot/1.0`, and reads at most the first 300 KB of HTML.

## Platform differences
- **Web/desktop:** Tiptap rich editor with formatting bar, drag-and-drop/paste upload, clip recording, AI rewrite, keyboard pickers.
- **Mobile:** native composer without the rich editor. It has library, camera and document pickers, and the same drafts, mentions, plan size check and commands. Messages are rendered by `Body.tsx`. The long-press sheet includes Copy text.

## Code map
- [Composer.tsx](../src/components/chat/Composer.tsx): web composer, sending, uploads, mentions, drafts, rewrite.
- [RichEditor.tsx](../src/components/chat/RichEditor.tsx): Tiptap setup, Slack-style marks, shortcuts, FormatBar, link form.
- [MessageItem.tsx](../src/components/chat/MessageItem.tsx): message row, actions, edit box, reactions, unfurl card, call card.
- [ThreadPanel.tsx](../src/components/chat/ThreadPanel.tsx): thread side panel.
- [useMessages.ts](../src/components/chat/useMessages.ts): paging, realtime, saved store, reaction toggling.
- [ChannelView.tsx](../src/components/chat/ChannelView.tsx): message list. [typing.tsx](../src/components/chat/typing.tsx): typing indicator (conversation and thread).
- [Views.tsx](../src/components/chat/Views.tsx): Threads, Saved, Search, Reminders views.
- [BlockKit.tsx](../src/components/chat/BlockKit.tsx): Block Kit rendering ([Integrations](integrations.md)).
- [src/lib/format.ts](../src/lib/format.ts): mrkdwn ↔ HTML/editor conversion. [src/lib/mentions.ts](../src/lib/mentions.ts): `resolveMentions`.
- [src/app/api/unfurl/route.ts](../src/app/api/unfurl/route.ts): link previews.
- Mobile: [Composer.tsx](../mobile/components/Composer.tsx), [MessageRow.tsx](../mobile/components/MessageRow.tsx), [Body.tsx](../mobile/components/Body.tsx), [saved.ts](../mobile/lib/saved.ts), [search.tsx](../mobile/app/search.tsx), [reminders.tsx](../mobile/app/reminders.tsx).

## Limitations and notes
- **There are no scheduled messages.** `mobile/app/schedule.tsx` schedules meetings ([Meetings](meetings.md)), not messages.
- Deleting a message removes its files: the web client deletes them through the Storage API first (policy `uploaders delete own attachments`), and the `messages_delete_files` trigger drops any object rows left when a message is soft- or hard-deleted. Rows dropped by the trigger leave their bytes in the backing store.
- `edit own` lets an author update any column of their own message. Pinning and soft-deleting go through plain updates or RPCs, and admins cannot delete other people's messages from the UI.
- The reaction DELETE subscription is not filtered by channel. Each open conversation receives every reaction removal it is allowed to see.
- `has:link` is a substring match on `http`, and the result count is capped at 50.
- Without `pg_cron`, reminders are only delivered while the user has a client open (30 s polling).
- The web saved-ids cache is a module-level variable that is never reset on sign-out (mobile has `resetSaved`).
- `resolveMentions` must be kept in sync with its mobile copy (`mobile/lib/format.ts`).
