# Slash commands

Typing a message that starts with `/` in the composer runs a client-side command instead of posting text. Commands are implemented twice: [src/components/chat/commands.ts](../src/components/chat/commands.ts) for web/desktop and [mobile/lib/commands.ts](../mobile/lib/commands.ts) for mobile. The mobile file is a port, and both files have the same command list.

## What users can do

Typing `/` followed by letters (with nothing else in the box) opens a picker of the matching commands, each with a plain description. Once `/remind`, `/status` or `/dnd` is typed in full, the picker offers ready-made choices (`CHOICES`), such as `/remind in 20 minutes`; picking one fills it in. On the web, Up/Down (or hovering) move the selection and Tab, or Enter on an incomplete name, fills in the command; Enter on a complete name runs it, in any letter case (for the three commands with choices, Enter fills in the highlighted choice). Esc hides the picker until the text changes. Clicking a command also fills it in. In DMs the web picker leaves out the channel-only commands (`/topic`, `/invite`, `/leave`, listed in `CHANNEL_ONLY`).

| Command | Syntax | Effect | Where it works |
|---|---|---|---|
| `/remind` | `/remind in 20 minutes <text>` · `/remind at 3:30pm <text>` · `/remind tomorrow at 9am <text>`, or the time last: `/remind <text> in 1 hour` (`me` is optional) | Creates a row in `reminders` and shows "I'll remind you ... Tue, Dec 22, 3:30 PM" | Anywhere |
| `/reminders` | `/reminders` | Opens the Reminders view (web) or the `/reminders` screen (mobile) | Anywhere |
| `/status` | `/status <emoji> <text>` · `/status clear` | Sets or clears `profiles.status_emoji/status_text` (text is truncated to 100 chars, no expiry) | Anywhere |
| `/dnd` | `/dnd 30m` · `/dnd 2h` · `/dnd off` (no argument means 1h) | Sets `profiles.dnd_until` or clears it | Anywhere |
| `/topic` | `/topic <text>` (empty clears it) | Updates `channels.topic` (truncated to 250 chars) | Channels only |
| `/invite` | `/invite @user [@user ...]` | Upserts `channel_members` rows for matching usernames | Channels only |
| `/leave` | `/leave` | Deletes your `channel_members` row and reloads the sidebar. Refused in `#general` | Channels only |
| `/me` | `/me <action>` | Posts `_<action>_` (italic; each line on its own when there are several). Underscores inside the action (`snake_case`) stay part of it | Anywhere |
| `/shrug` | `/shrug <text>` | Posts `<text> ¯\_(ツ)_/¯` | Anywhere |
| `/summarize` | `/summarize` | Shows an AI summary as a notice only you can see ([AI features](ai-features.md)) | Any conversation, paid plans |

Notices returned by commands appear under the composer with "· only visible to you". Errors appear in red, as do unknown commands: "There's no /x command. Type / to see what you can use." Error messages say what is missing and give one example to copy; don't use `<placeholders>` or "Usage:".

## Parsing rules
- A command only runs when the body starts with `/` **and no files are attached**. With attachments, the text is posted literally.
- The match is `^/(\w+)(?:\s+(.*))?$`: the name must be followed by a space or the end, so text that starts with a path (`/usr/bin is full`) is posted as a message instead of failing as the unknown command `/usr`. The command name is case-insensitive and the argument is trimmed.
- **Durations** (`parseDuration`): a number (decimals allowed) followed by `m|min|mins|minute(s)|h|hr|hrs|hour(s)|d|day(s)|w|week(s)`, for example `20m`, `1.5 hours`, `3 days`. `a`/`an` counts as 1 (`an hour`). `/dnd` also takes a leading `for`.
- **Reminder times** (`parseWhen`, after removing a leading `me `). The time is looked for at the start, then at the end:
  - `in <duration>`: now plus the duration. At the start, `in` can be left out (`20m call Sam`).
  - `at 15:30`, `at 3:30pm`, `at 3pm`: today at that local time, or tomorrow if it has already passed. A bare `at 3` asks whether am or pm is meant. Impossible times such as `25:99` or `13pm` are refused.
  - `tomorrow`: tomorrow at 09:00 local time. `tomorrow at 3pm` and `at 3pm tomorrow` set the time.
  - A leading `to ` in the reminder text is dropped (`/remind me in 1h to call Sam`).
  - An empty text or one over 1,000 characters (the table's limit) gets a readable message instead of the database error.
- **/status:** the emoji is the first word only if it contains an `Extended_Pictographic` character. Without an emoji, the whole argument is the text.
- **/invite:** every `@?[\w.-]+` token is matched against the usernames of loaded profiles (case-insensitive). On the web, names that match no one are listed in the notice ("We couldn't find @x"); if none match, that is the error. Mobile ignores unknown names silently.
- **/dnd:** a zero duration (`/dnd 0m`) is refused with the error message.
- **Channels only** commands fail in DMs with "/<cmd> only works in channels, not in direct messages.".
- `/me` and `/shrug` return a `body` that replaces the typed text. The Composer then posts it as a normal message (with mention resolution).

## How it works
`runCommand(input, ctx)` returns:
- `null` if the input does not look like a command (the input is then sent as text),
- `{ body }` to post that text instead,
- `{ notice }` or `{}` to post nothing (and optionally show a private notice).

It throws an `Error` when something is missing or wrong, and the composer shows the message. All writes go directly to Supabase with the user's session, so RLS decides what is allowed. For example, `/topic` needs the `members update channel` policy.

Reminders are delivered by `fire_reminders()` ([20261102020000_phase2_collaboration.sql](../supabase/migrations/20261102020000_phase2_collaboration.sql)), which posts "Reminder: <text>" from the bot name "Reminders" into the user's self-DM. See [Messaging](messaging.md#reminders).

## Platform differences

| Aspect | Web / desktop | Mobile |
|---|---|---|
| `/reminders` | `ctx.openReminders()` switches the store view to `reminders` | `router.push("/reminders")` |
| `/leave` | Reloads the sidebar | Reloads and calls `router.back()` |
| `/summarize` | `fetchSummary(channel, threadId)`, thread-aware | Calls `${WEB_URL}/api/ai/summarize` with only `channelId` (whole conversation, even in a thread) |
| `when()` helper | Private | Exported (used elsewhere in mobile) |
| Picker | Keyboard navigation plus mouse | Tap list (see [mobile/components/Composer.tsx](../mobile/components/Composer.tsx)) |

## How to add a command
1. Add `["/name", "hint"]` to `COMMANDS` in **both** `src/components/chat/commands.ts` and `mobile/lib/commands.ts`.
2. Add a `case "name":` to the `switch` in both `runCommand` functions. Return `{ body }`, `{ notice }` or `{}`, or call `fail("...")` with a plain sentence and one example.
3. Use `room()` if the command only makes sense in channels.
4. If the command needs new context (like `openReminders`), extend `CommandCtx` and pass it in from the composer call site (`Composer.tsx` → `runCommand(body, {...})`).
5. Any server-side effect must be allowed by RLS for the calling user, or exposed through a `security definer` RPC.

## Code map
- [src/components/chat/commands.ts](../src/components/chat/commands.ts): web command list, parsers, `runCommand`.
- [mobile/lib/commands.ts](../mobile/lib/commands.ts): mobile port.
- [src/components/chat/Composer.tsx](../src/components/chat/Composer.tsx): picker UI, runs commands before sending.
- [mobile/components/Composer.tsx](../mobile/components/Composer.tsx): mobile picker and call site.

## Limitations and notes
- The two implementations are maintained by hand and can drift. Keep them in sync.
- Reminder times use the client device's local time zone.
- On mobile, `/status` and `/dnd` do not check the result of the update for errors and always report success. The web shows the error.
- `/leave` works for private channels, which you cannot rejoin without an invite. It refuses `#general` (web; the database's leave policy refuses it on every platform).
- `/invite` can only add people whose profiles are loaded in the client store.
