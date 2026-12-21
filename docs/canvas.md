# Canvas

A canvas is a shared markdown document attached to a channel: one per channel, and not available in DMs. Any channel member can edit it. Lines written as `- [ ] task` become a checklist that anyone can tick. It is available on web/desktop (a side panel) and on mobile (a full screen).

## What users can do
- **Open:** on the web, use the **Canvas** button in the channel header (hidden in DMs), which opens a right-hand panel. On mobile, use **Canvas** on the channel details screen (`/details/[id]`, hidden in DMs), which opens `/canvas/[id]`.
- **Read mode** renders the document line by line:
  - `#`, `##`, `###` headings
  - `- [ ] item` / `- [x] item` checklist items with a checkbox. Ticking an item rewrites that line and saves.
  - `- ` / `* ` / `• ` bullets and `1. ` / `1) ` numbered items, indented by their leading spaces (web only)
  - all other lines use the normal message formatting (bold, links, @mentions, #channels; see [Messaging](messaging.md#formatting-syntax))
- The header shows checklist progress, for example "3/5 done".
- **Edit / Done** toggles a plain monospace text editor. While you edit, the text is saved automatically 800 ms after the last keystroke, and **Done** saves immediately.
- The footer shows "Last edited by <name> · <time>", a hint about the syntax, or the save error.
- Changes from other people appear live.

## How it works
- On open, the client selects `canvases` by `channel_id` (`maybeSingle`). If there is no row yet, it shows an empty canvas.
- It subscribes to the realtime channel `canvas:<channelId>` for `postgres_changes` on `public.canvases` filtered by `channel_id`, and replaces the local row with each change.
- Saving is an `upsert({ channel_id, body, updated_at, updated_by })`. The first save creates the row.
- Toggling a checkbox flips `[ ]` and `[x]` on that line index and saves the whole body.
- Edits are last-write-wins on the whole body. There is no merging, locking or version history.

## Data model
`public.canvases` ([20261102040000_phase3_platform.sql](../supabase/migrations/20261102040000_phase3_platform.sql)):

| Column | Type | Notes |
|---|---|---|
| `channel_id` | uuid PK | references `channels`, `on delete cascade` |
| `body` | text | default `''`, `check (length(body) <= 100000)` |
| `updated_by` | uuid | default `auth.uid()`, `on delete set null` |
| `updated_at` | timestamptz | set by the client on save |

RLS policies:
- `canvas readable` (select): `can_read(channel_id)`, so readers of public channels can see the canvas.
- `members create canvas` (insert): `is_member(channel_id)`.
- `members edit canvas` (update): `is_member(channel_id)`.
- There is no delete policy. The table is in the `supabase_realtime` publication.

## Platform differences

| Aspect | Web | Mobile |
|---|---|---|
| Entry point | Channel header button, side panel | Details screen button, stack screen `canvas/[id]` |
| Checklist regex | `- ` or `* `, `[x]` case-insensitive, space after `]` optional | Same as web |
| Line endings | `\r\n`, `\r`, U+2028, U+2029 and U+0085 all count as line breaks, and are stored as `\n` on save | Same as web |
| Headings | Rendered with inline formatting | Plain bold text |
| Bullets / numbered lists | Rendered with markers and indent | Rendered as plain formatted lines |
| Progress | Badge in the panel header | In the screen title |

## Code map
- [src/components/chat/Canvas.tsx](../src/components/chat/Canvas.tsx): web panel, parsing, autosave, realtime.
- [src/components/chat/ChannelView.tsx](../src/components/chat/ChannelView.tsx): Canvas button and panel mount.
- [mobile/app/canvas/[id].tsx](../mobile/app/canvas/%5Bid%5D.tsx): mobile screen.
- [mobile/app/details/[id].tsx](../mobile/app/details/%5Bid%5D.tsx): mobile entry button.
- [src/lib/format.ts](../src/lib/format.ts) (`renderBody`) and [mobile/components/Body.tsx](../mobile/components/Body.tsx): inline rendering.

## Limitations and notes
- There is one canvas per channel, and there are no canvases in DMs (the UI hides the entry point there; the table itself would allow it).
- Concurrent editors overwrite each other's whole body. A realtime update arriving while you are in edit mode does not change your draft, and your next autosave wins.
- Ticking a checkbox works by line index, so a remote edit that shifts lines just before you tick can toggle the wrong line.
- Non-members of a public channel can read the canvas but get an RLS error if they try to save.
- Archived channels are not blocked by the canvas policies.
- The web and mobile parsers differ only in rendering (see the table): mobile shows headings as plain bold text and bullets as plain lines.
- Unicode line separators (U+2028/U+2029, inserted by some editors and keyboards) are treated as line breaks since December 21, 2026. Text that reaches the editor with no line breaks at all (for example from a tool that types without Enter) is stored as one line and renders as one line; that is what happened to the Pluto Test Co canvas in the December 21 re-test (59 characters, no break characters).
