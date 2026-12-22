# Canvas

A canvas is a shared markdown document attached to a channel: one per channel, and not available in DMs. Any channel member can edit it. Lines written as `- [ ] task` become a checklist that anyone can tick. It is available on web/desktop (a panel in the message area) and on mobile (a full screen).

## What users can do
- **Open:** on the web, use the **Canvas** button in the channel header (hidden in DMs), which opens a panel between the header and the composer: beside the messages in a wide pane (`@3xl` container, 26rem), or as an overlay over the messages in a narrow one. It no longer covers the channel header or composer. On mobile, use **Canvas** on the channel details screen (`/details/[id]`, hidden in DMs), which opens `/canvas/[id]`.
- **Read mode** renders the document line by line:
  - `#`, `##`, `###` headings
  - `- [ ] item` / `- [x] item` (or `* [ ]`) checklist items with a checkbox. Ticking an item changes only the box in that line (a `*` item stays `*`, on web and mobile) and saves; the box shows the new state at once while the save is pending.
  - fenced code blocks: everything from a ` ``` ` line (a language tag after it is ignored) to the closing ` ``` `, or the end, is one code block, and nothing inside it is read as a checklist, heading or list. ` ```code``` ` on a single line is inline formatting as in messages.
  - `- ` / `* ` / `• ` bullets and `1. ` / `1) ` numbered items, indented by their leading spaces (web only)
  - all other lines use the normal message formatting (bold, links, @mentions, #channels; see [Messaging](messaging.md#formatting-syntax))
- Long URLs and unbroken words wrap inside the panel instead of overflowing it.
- The header shows checklist progress, for example "3/5 done" (items inside code blocks don't count).
- **Keyboard:** opening the panel moves focus into it, and closing it returns focus to where it was (usually the Canvas button). **Esc** while editing works like **Done**; **Esc** while reading closes the panel.
- **Edit / Done** toggles a plain monospace text editor. While you edit, the text is saved automatically 800 ms after the last keystroke, and **Done** saves immediately (nothing is written if the text didn't change). Closing the panel with unsaved changes still saves them.
- If someone else saved first, the editor keeps your text and says "Someone else changed this canvas while you were editing… click Done to save it over their version"; autosave pauses until then.
- While editing, the footer shows where the text stands: "Unsaved changes" (typed, autosave pending), "Saving…" or "All changes saved". Otherwise it shows "Last edited by <name> · <time>" (with the day once it isn't today, e.g. "Yesterday at 3:04 PM", and the full date on hover), a hint about the syntax, or the save error.
- Changes from other people appear live.

## How it works
- On open, the client selects `canvases` by `channel_id` (`maybeSingle`). If there is no row yet, it shows an empty canvas.
- It subscribes to the realtime channel `canvas:<channelId>` for `postgres_changes` on `public.canvases` filtered by `channel_id`, and replaces the local row with each change.
- Every save is conditional on the version it was based on: an `update` filtered by `updated_at = <base version>` (or an `insert` when no row exists yet). No matched row, or a unique-key collision on insert, is a conflict: the client reloads the latest row and shows the conflict message. Saves run one at a time, each based on the version the previous one produced.
- `updated_at` and `updated_by` are stamped by the server (`canvases_stamp` trigger, [20261223040000_p2_projects_canvas.sql](../supabase/migrations/20261223040000_p2_projects_canvas.sql)); the values the client sends are only a fallback. The trigger also keeps `channel_id` from being changed on update.
- Ticking a checkbox sets (rather than flips) the box on the newest known version. Ticks are queued and saved one after another, each on top of the version the previous one produced; if someone saved in between it retries once, and gives up with "Someone else changed this canvas just now…" if that line is no longer the same checklist item.
- There is no merging, locking or version history.

## Data model
`public.canvases` ([20261102040000_phase3_platform.sql](../supabase/migrations/20261102040000_phase3_platform.sql)):

| Column | Type | Notes |
|---|---|---|
| `channel_id` | uuid PK | references `channels`, `on delete cascade` |
| `body` | text | default `''`, `check (length(body) <= 100000)` |
| `updated_by` | uuid | `on delete set null`; set to `auth.uid()` by the `canvases_stamp` trigger on every client write |
| `updated_at` | timestamptz | set to `clock_timestamp()` by the `canvases_stamp` trigger; doubles as the version clients save against |

RLS policies:
- `canvas readable` (select): `can_read(channel_id)`, so readers of public channels can see the canvas.
- `members create canvas` (insert): `is_member(channel_id)`.
- `members edit canvas` (update): `is_member(channel_id)`.
- There is no delete policy. The table is in the `supabase_realtime` publication.

Trigger `canvases_stamp` (before insert/update, [20261223040000_p2_projects_canvas.sql](../supabase/migrations/20261223040000_p2_projects_canvas.sql)): stamps `updated_at` and `updated_by` (for client roles, `auth.uid()` regardless of what was sent) and pins `channel_id` on update.

## Platform differences

| Aspect | Web | Mobile |
|---|---|---|
| Entry point | Channel header button, panel in the message area (beside or over the messages) | Details screen button, stack screen `canvas/[id]` |
| Checklist regex | `- ` or `* `, `[x]` case-insensitive, space after `]` optional | Same as web |
| Line endings | `\r\n`, `\r`, U+2028, U+2029 and U+0085 all count as line breaks, and are stored as `\n` on save | Same as web |
| Headings | Rendered with inline formatting | Plain bold text |
| Bullets / numbered lists | Rendered with markers and indent | Rendered as plain formatted lines |
| Progress | Badge in the panel header | In the screen title |

## Code map
- [src/components/chat/Canvas.tsx](../src/components/chat/Canvas.tsx): web panel, parsing, autosave, realtime.
- [src/components/chat/ChannelView.tsx](../src/components/chat/ChannelView.tsx): Canvas button and panel mount.
- [20261223040000_p2_projects_canvas.sql](../supabase/migrations/20261223040000_p2_projects_canvas.sql): `canvases_stamp` trigger.
- [mobile/app/canvas/[id].tsx](../mobile/app/canvas/%5Bid%5D.tsx): mobile screen.
- [mobile/app/details/[id].tsx](../mobile/app/details/%5Bid%5D.tsx): mobile entry button.
- [src/lib/format.ts](../src/lib/format.ts) (`renderBody`) and [mobile/components/Body.tsx](../mobile/components/Body.tsx): inline rendering.

## Limitations and notes
- There is one canvas per channel, and there are no canvases in DMs (the UI hides the entry point there; the table itself would allow it).
- Concurrent editors don't silently overwrite each other: the second save gets a conflict and must choose to save over the other version with **Done**, which replaces the whole body. A realtime update arriving while you have unsaved changes does not change your draft (with no changes, the draft follows it).
- Ticking a checkbox works by line index, but it only applies if that line is still the same checklist item text; otherwise the tick is dropped with a message.
- Non-members of a public channel can read the canvas but get an RLS error if they try to save.
- Archived channels are not blocked by the canvas policies.
- The web and mobile parsers differ only in rendering (see the table): mobile shows headings as plain bold text and bullets as plain lines.
- Unicode line separators (U+2028/U+2029, inserted by some editors and keyboards) are treated as line breaks since December 21, 2026. Text that reaches the editor with no line breaks at all (for example from a tool that types without Enter) is stored as one line and renders as one line; that is what happened to the Pluto Test Co canvas in the December 21 re-test (59 characters, no break characters).
