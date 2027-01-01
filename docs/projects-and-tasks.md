# Projects and tasks

Workchime includes a Jira-style tracker. Members of a company create **projects**, add people to them, and track **tasks** on a Kanban board or in a sortable list. Every task gets a key made from its project key (for example `WEB-12`), and has a status, priority, type, assignee, due date, labels, story points, comments and a change history. The tracker is available on the web app (and so on the Electron desktop app, which wraps it) and has a native port in the Expo mobile app.

## What users can do

### Roles and permissions

There are two kinds of roles. The project role is stored in `project_members.role`. The company role comes from `company_members`.

| Who | Can see the project | Create / edit tasks | Delete a task | Manage settings and people | Create projects |
| --- | --- | --- | --- | --- | --- |
| Company owner/admin (`is_company_admin`) | Every project in the company, including ones they are not in | Yes | Any task | Yes | Yes |
| Project admin (`role = 'admin'`) | Yes | Yes | Any task in the project | Yes | Yes (if not a guest) |
| Project member (`role = 'member'`) | Yes | Yes | Only tasks they reported | No (they can only leave) | Yes (if not a guest) |
| Company member who is not in the project | No (RLS hides it) | No | No | No | Yes |
| Guest | Only projects they were added to | Yes, in those projects | Only tasks they reported | Only if made a project admin | No |

Notes:

- Access only counts while the user is an active member of the project's company (`company_role(...) is not null` in `can_access_project`).
- The client mirrors these rules: `useCanManage` (web) and `canManage` in [mobile/lib/tasks.ts](../mobile/lib/tasks.ts) return true for company admins (`isAdmin(me)`, meaning company role `owner` or `admin`) and for project admins.
- In the UI, the "Create project" button is hidden for guests. The database also refuses: `create_project` raises `guests cannot create projects`.
- Guests can still be *added* to a project. The insert policy only requires an active company member, whatever their role.

### Projects

- **Browse projects** (web: the *Projects* view, `ProjectList`): active projects are shown as cards, with archived projects in a separate section below. Each card shows the key badge, name, lead, description, a progress bar (done/total), "N open · N done · N assigned to you" ("Loading tasks…" until the first load), and up to 5 member avatars. The counts update live: any task change (Realtime, limited by RLS) reloads them, debounced by 400 ms. Company admins also see projects they are not in, marked "You're not in this project".
- **Create a project** (`CreateProject` modal, or the "+" on the sidebar *Projects* section):
  - Name: required, up to 80 characters.
  - Key: 2-10 characters, uppercase letters and digits, starting with a letter. It is suggested from the name: the initials of a multi-word name (up to 5) or the first 4 characters of a single word. The key **cannot be changed later**.
  - Optional description, up to 2000 characters.
  - Optional people: a name search over the company's active members.
  - The creator becomes the project's admin and lead. The people they picked join as members.
  - The key is checked as it is typed: a key that doesn't start with a letter or is too short, or one already used in the workspace (`project_key_taken`, which answers only yes/no for that exact key), is explained in red under the fields and the Create button stays disabled. Errors from `create_project` are shown in the app's own words ("WEB is already used by another project. Pick a different key.") and are cleared as soon as the name or key is edited.
- **Sidebar** (`SidebarProjects`): lists the non-archived projects the user is in as quick links, plus "All projects", or "+ Browse projects" when the user is in none.
- **Project settings** (gear icon for managers, people icon for others). On the web it has two tabs:
  - *People*: lists members with their role. Managers can add people (from the company's active members who are not in the project yet), switch each person's role between Admin and Member, and remove people. Anyone can leave (the "x" on their own row). Removing someone unassigns their **open** tasks in that project. The last project admin cannot leave, be removed or be demoted to Member unless a company admin does it ("a project needs at least one admin; make someone else admin first"); for non-company-admins the role picker of the last admin is disabled with that hint, and the `project_members_keep_admin` trigger enforces it in the database.
  - *Details*: name, description, project lead (must be a project member), key and creation info. Managers can save changes ("Changes saved." appears next to the button until the next edit), **Archive / Restore** the project, and **Delete** it. Deleting asks the user to type the project key and deletes all its tasks for everyone. Non-managers see these fields disabled.
- A long project name is cut short in the settings title (full name on hover) instead of running out of the dialog.
- **Losing access to an open board**: if someone removes the user from the project they are looking at, or deletes it, the board closes and the project list says "You no longer have access to <name>. You were removed from the project, or it was deleted." Leaving or deleting a project yourself closes it without the notice.
- **Archived projects**: shown dimmed under "Archived", and read-only. The "Create" buttons and quick-add are hidden, cards can't be dragged, the list's status dropdown is disabled, and the task dialog shows the task without edit controls (no comment box, no Delete) under a note that the project is archived. Archived projects are excluded from the project picker when creating a task. The database enforces this too: the `tasks_archived_guard` and `task_comments_archived_guard` triggers ([20261224050000_p3_projects.sql](../supabase/migrations/20261224050000_p3_projects.sql)) refuse inserts, updates and deletes of an archived project's tasks and comments made by a client ("this project is archived; restore it to make changes"). Restoring the project makes it editable again.

### Board and list views (web)

Opening a project shows `ProjectBoard`:

- **Board mode**: four columns, *To do*, *In progress*, *In review* and *Done*, each with a count. From the `md` breakpoint up the columns share the available width (14-20rem each), so all four fit beside the sidebar; narrower than that, the board scrolls sideways. Cards show the title, up to 3 labels, the type icon, the key (struck through when done), the due date (red when overdue), the priority icon and the assignee avatar.
  - **Drag and drop** (HTML5 drag events) moves a card between columns and reorders it within a column. The new `position` is the midpoint between its neighbours in the *full* column, so cards hidden by a filter keep their order.
  - **Quick add** ("+ Create" at the foot of each column): type a title (up to 300 characters) and press Enter. The task is added to the end of that column and the field stays focused for the next title. Esc cancels.
  - **Column colors**: project managers can give each column one of eight light backgrounds, or the default, with the palette button in its header. Everyone in the project sees them, on mobile too. My tasks, which spans projects, keeps the default.
- **List mode** (`TaskTable`): a table with Key, Summary, Status, Priority, Assignee, Due and Updated columns. Click a header to sort; it defaults to key, descending. The status can be changed inline from a dropdown. A long unbroken word in a title wraps instead of pushing the Due and Updated columns off screen. With no rows, a project says either "No tasks in this project yet." with a **Create a task** button (when the user can add tasks), or "No tasks match these filters." with **Clear filters**.
- **Due dates** read "Mar 5", with the year added when it isn't the current year ("Mar 5, 2027"), on cards and in the list alike; the full date is in the tooltip. The task's History always shows the year.
- The board/list choice is remembered per browser in `localStorage` (`tm:board-mode` for project boards, `tm:my-tasks-mode` for My tasks). The toggle is shown at every width (icons only below `lg`).
- **Filters** (these apply to both modes):
  - Text search over the key, title and labels.
  - Assignee avatars; several can be selected, plus "Unassigned".
  - "Only my tasks".
  - Type (Task / Bug / Story / Epic).
  - "Clear filters".
- Changes are **optimistic**: the card moves at once and the database catches up. On error an alert is shown, but the board is not rolled back until the next realtime refresh.

### Creating tasks

`CreateTask` modal (from a board's "Create" button, or "Create task" on My tasks):

| Field | Rules |
| --- | --- |
| Project | Only non-archived projects the user is in, or all of them for company admins. Fixed when opened from a board. |
| Type | Task (default), Bug, Story, Epic |
| Summary (title) | Required, 1-300 characters |
| Description | Optional, up to 20,000 characters. [Markdown](#descriptions), with a toolbar and a preview |
| Assignees | Any number of project members, or nobody |
| Priority | Highest, High, Medium (default), Low, Lowest |
| Dates | Optional start date, due date, due time and reminder ([Dates and reminders](#dates-and-reminders)) |
| Create another | Keeps the modal open and clears the title and description |

The status is "To do", or the column the modal was opened from. A user who is in no projects sees "You're not in any projects yet...".

### The task dialog

`TaskDialog` opens as a wide modal when a task is clicked anywhere: a board, the list, My tasks, the Activity feed, a toast, a push notification, or a `/?task=<id>` link. It shows:

- **Header**: the project name (click it to open the board), the type icon and the key, on one line: a long project name is cut short (full name on hover) and the key never wraps. "Archived" is shown for an archived project's task, which is read-only.
- **Title**: edited inline. Enter or blur saves, Esc reverts, and an empty title is not saved. A title someone else saves while you are typing doesn't overwrite your draft; otherwise it follows their change.
- **Description**: [Markdown](#descriptions), shown formatted; click it or **Edit** to change it, then Save or Cancel. On Save the stored description is re-read; if someone else changed it since editing began, an amber warning appears ("Someone else changed this description while you were editing…") with **Save anyway** (replaces theirs) or **use theirs** (discards the draft).
- **Cover**: the task's [cover](#covers), above everything else.
- **Checklists**: see [Checklists](#checklists).
- **Attachments**: see [Attachments](#attachments).
- **Sidebar**:
  - Status dropdown.
  - Assignees: one or more project members, added from a list and removed with the "x". An "Assign to me" shortcut appears when the user is in the project and not assigned.
  - Reporter (read-only).
  - Priority and type.
  - Start date, due date, due time and reminder. Dates and times are saved on blur, Enter or when the dialog closes, not on every keystroke, and only when whole and valid (year 1900 or later); a half-typed one is reverted. Red when overdue.
  - Story points (a number of 0 or more, step 0.5, saved on blur).
  - Labels: Enter or comma adds a label, up to 30 characters, lowercased and de-duplicated; the project's other labels are suggested. Click a label to change its [color](#label-colors) or remove it.
  - Cover color, [task color](#task-color) (project lead and managers), and the project's [custom fields](#custom-fields).
  - Created / Updated / Done timestamps.
  - **Copy link**, which copies `/?task=<id>` resolved to the app domain.
  - **Delete**, shown only to the reporter and to managers. It asks for confirmation, and the task's comments and history are deleted with it.
- **Comments tab**: post with the Comment button or Ctrl/Cmd+Enter (up to 10,000 characters). Comments are listed newest first. Type `@`, or use the @ button, to mention anyone who can open the project: its members and the company's owners and admins. Authors can edit their own comments, which marks them "(edited)". Authors and project managers can delete comments.
- **History tab**: one line per change, such as "X changed the status from To do to In progress", or "created the task".

Saving is optimistic. If the database refuses a change, the field is **put back** to its previous value and an alert is shown (added in commit `3e92d29`).

### Assignee hints (commit 3e92d29)

The database refuses an assignee who is not a project member (`tasks can only be assigned to people in the project`, raised by the `tasks_before` trigger). The clients turn that raw error into a readable hint:

- Web, `taskError` in [Projects.tsx](../src/components/chat/Projects.tsx): "Only people in this project can be assigned. Add them in Project settings (People) first."
- Mobile, `taskError` in [mobile/lib/format.ts](../mobile/lib/format.ts): "Only people in this project can be assigned. Add them to the project first, then assign the task."

The assignee pickers also say "Project members only" up front. `CreateTask` drops a chosen assignee who is no longer in the selected project (for example after switching projects) and sends `null` instead.

### My tasks

`MyTasksView` (the *Tasks* rail button on the web) has two tabs: **Assigned to me** and **Reported by me**. Each tab lists up to 500 tasks across all projects the user can see, most recently updated first. Switching tabs shows the loading placeholder until the new tab's tasks arrive; `useLiveTasks` keeps each list with the query it came from, so the previous tab's tasks are never shown under the new one.

- In list mode, open tasks are shown in a table, and done tasks sit behind a "Done (N)" toggle. The subtitle shows "N overdue".
- In board mode, the four status columns span projects. Dragging a card changes **only the status**, because `position` only orders cards within one project's column. There is no quick add.

### Statuses, priorities and types

| Status (`tasks.status`) | Label |
| --- | --- |
| `todo` | To do |
| `in_progress` | In progress |
| `in_review` | In review |
| `done` | Done |

Moving a task into `done` sets `completed_at`. Moving it out clears that field again. The server owns this field: any value a client sends is ignored (`tasks_before`).

| Priority | Icon / color (web) |
| --- | --- |
| `highest` | double chevron up, red |
| `high` | chevron up, orange |
| `medium` (default) | equals, amber |
| `low` | chevron down, blue |
| `lowest` | double chevron down, sky |

Types: `task` (default), `bug`, `story`, `epic`. They are visual only; there is no epic/child hierarchy.

A task is **overdue** when it is not done and its due time has passed, or, without a due time, its due date is earlier than today (local time). Reports, the project list and the *overdue* rule go by the day only.

### Descriptions

Descriptions are Markdown: headings (`#`), `**bold**`, `_italic_`, `~~strikethrough~~`, links, bulleted, numbered and nested lists, `- [ ]` boxes, quotes, code and `---`. The toolbar adds them, and Ctrl/Cmd+B, I and K do bold, italic and links. `*text*` is bold, not italic, as in messages. Boxes in a description can't be ticked; use a checklist for that. `markdownBlocks` in [tasks.ts](../src/lib/tasks.ts) splits the text and `renderBody` formats it, escaping any HTML.

### Several assignees

`tasks.assignee_ids` holds everyone assigned, in the order they were added. `assignee_id` is always the first of them, kept in step by `tasks_before`, so app versions that know only one assignee keep working: when they change it, the first person is replaced and the others stay. Everyone newly assigned is notified. Rules, comments, *My tasks*, the board filter and reports cover every assignee, so in *Reports* a shared task counts for each person.

Someone who leaves the project or the workspace is taken off its open tasks (`project_members_unassign`).

### Dates and reminders

- `due_date` is the day. `due_at` is the exact time, when one was given; each person sees it in their own time zone.
- The start date can't be after the due date.
- The reminder goes to everyone assigned, or to the reporter when nobody is, in the app and as a push. It is sent once, and not for a finished task or an archived project. Changing the due date, time or reminder sets it again.
- Without a due time, the reminder counts from the hour of the workspace's daily run (**Admin > Automation**) on the due date. A later change to that hour or time zone doesn't move reminders already set.
- `fire_task_reminders()` sends them every minute through pg_cron. Rules such as *due soon* are separate, so a task can get both.

### Label colors

A label's color belongs to the project (`project_labels`) and shows on every task there. Anyone who can edit tasks can pick one of ten colors; without one a label is light blue. Project managers can also delete a label from the whole project, which removes it from all its tasks.

### Checklists

A task can have several checklists, each with a name, a progress bar and items to tick, edit and delete. Enter adds an item and waits for the next; on the web, pasting several lines adds one item for each. Cards show the total ("3/7"). The database counts it (`checklist_total`, `checklist_done`), and every change to a checklist also updates its task, which is how open boards and dialogs follow it live. Items can't be reordered, and have no assignee or due date of their own. Checklist changes aren't in the History.

### Custom fields

A project can add up to 30 fields of its own to its tasks: text, number, date, checkbox or dropdown (up to 50 options, each with an optional color). Project managers set them up on the web in **Project settings > Fields**: add, rename, reorder, delete, and choose whether a field shows on cards. A field's type can't be changed afterwards. Deleting a field, or a dropdown option, removes it from every task that had it.

Everyone who can edit tasks fills them in, in the task on the web and on mobile. A field that is empty doesn't show on the card. The values are in `tasks.fields` as `{"<field id>": value}`; `clean_task_fields()` checks each one, and the apps save one field at a time through `set_task_field`, so two people filling in different fields don't undo each other. Changes are in the History. Custom fields can't be used in filters, templates, rules or reports, and aren't in the create form.

### Attachments

Files of any type, up to 1 MB each and 100 for each task. On the web, use **Attach files**, drop files on the list or paste a picture; on mobile, pick a photo, take one or pick a file. Images open in the app's image viewer; on mobile, other files open in the in-app browser. The uploader and project managers can delete a file, which can't be undone. Cards show how many there are, and the History shows files added and deleted.

Files are in the private bucket `task-files`, at `<project id>/<task id>/<uuid>/<name>`, readable only by people in the project. They count in the workspace's storage. The 1 MB limit is the same on every plan: the apps check it (`TASK_FILE_MAX`) and the bucket enforces it. Larger files attached before the limit stay. The app uploads the file, then adds the `task_attachments` row; the database takes the size and type from the stored file, and refuses a file that this person didn't upload for this task. Deleting a task or project deletes its files.

### Covers

A color, or one of the task's own JPEG, PNG, GIF or WebP images (**Make cover** beside the attachment), shown at the top of the card and the task. A task has one or the other: choosing one replaces the other. Deleting the image removes the cover.

### Task color

The project's lead and managers can give a task one of eight light backgrounds, or the default, with **Task color** in the task. It colors the whole card on the board, the row in the list and the card on mobile, for everyone in the project, in *My tasks* too. Other members don't see the picker, and the `tasks_card_color_guard` trigger refuses their changes.

### From a chat message

*More actions > Create task* on a message (web), or *Create task* after holding it (mobile), opens the form with the message's first sentence as the title and its text as the description ([message-task.ts](../src/lib/message-task.ts), ported to `mobile/lib/tasks.ts`). On Pro, the web form also offers **Write with AI** ([AI features](ai-features.md)). Everything can be edited before saving.

The task keeps `source_message_id` and shows **View original conversation**. The database only accepts a message the person can read, in the project's own workspace. Project members who aren't in that conversation see the copied text but can't open it.

### Blocked tasks

Anyone who can edit a task can mark it **Blocked**, with a reason. It shows on cards, lists and in reports.

### Automation

Project settings > **Automation** (web and desktop):

- **Templates** create one or more tasks at once: with *Create now*, on a schedule (daily, weekly or monthly, every N), or from a rule. Any project member can use one; project admins manage them.
- **Rules** run when a task's status changes, it is blocked, it is due soon or it is overdue. They notify the assignee, reporter or managers (the project's lead and admins), in the app and optionally by email. A status rule can create tasks from a template instead.

Rules for every project, the time and time zone of the daily run, and the weekly and monthly reports are in **Admin > Automation**. Every workspace starts with three rules: one day before the due date → assignee; overdue → assignee and managers; status changes → reporter. Nobody is notified about their own change, and each due date is notified once.

The daily part is `run_task_automation()`, every 15 minutes through pg_cron, once a day per workspace from its chosen hour.

### Reports

**Reports** in the sidebar (web and desktop) is for people who manage a project; workspace admins see all of them. It shows completion, tasks created and completed, status, workload and work done per person, overdue and blocked tasks, and activity, for a period and a project, with a CSV export. `project_analytics()` decides which projects are included. A project is marked:

- **Delayed**: it has overdue tasks, or open tasks past its *Target date* (Project settings > Details).
- **Blocked**: it has blocked tasks.
- **Quiet**: it has open tasks but nothing changed for 14 days.

Weekly (Monday) and monthly (the 1st) reports go to the same people for the same projects, in the app and by email, once turned on.

### Development links

With [GitHub connected](integrations.md#github), a task lists the pull requests, issues and commits that mention its key.

### Notifications

When someone is assigned to a task, either at creation or later, and they are not the person making the change:

1. An **in-app notification** is saved in `notifications` (`kind = 'task_assigned'`, title "<Actor> assigned you WEB-12", body = task title). It appears in the Activity feed alongside mentions and adds to the unread badge. While the app is open, it plays a chime and shows a toast. If the window is not focused and browser permission is granted, a system `Notification` is shown instead, with tag `task:<id>` so it doesn't duplicate the Web Push. No chime or toast is shown while the user is in Do Not Disturb.
2. A **push** (Web Push and native, via `push_to`) is sent unless the assignee is in Do Not Disturb (`profiles.dnd_until > now()`). It links to `/?task=<id>`.
3. An **email** goes to the assignee's auth email with the `task_assigned` template (see [Email](email.md)). The email is sent regardless of Do Not Disturb.

Someone **mentioned in a comment** gets an in-app notification (`kind = 'task_mention'`, title "<Actor> mentioned you on WEB-12") and a push, but no email. The database reads the mentions from the comment (`comment_mentions()`) and skips people who can't open the project. Editing a comment notifies only the people it adds.

When someone **comments**, a push only (no saved notification, no email) goes to the task's assignees and reporter, except the commenter, anyone mentioned in it and anyone in DND. Title: "<Name> commented on WEB-12"; body: the first 400 characters.

Opening a task, however it was opened, marks that task's unread notifications as read. See [Notifications](notifications.md) for the shared push pipeline.

## How it works

### Client state

- The shared store ([store.tsx](../src/components/chat/store.tsx)) holds:
  - `projects`, loaded by `reloadProjects()`: `projects.select("*, project_members(*)")` for the current company, ordered by name. RLS trims this to the projects the user can access.
  - `projectId` and `openProject(id | null)`, which switch the main view to `"projects"`.
  - `taskId` and `openTask(id | null)`. `Chat.tsx` renders `<TaskDialog key={taskId} />` whenever `taskId` is set.
  - `notifications` and `markNotificationsRead(ids?)`.
- A realtime channel `projects` re-runs `reloadProjects()` on any change to `projects` or `project_members`.
- The `?task=<id>` URL parameter is handled by `openLink` on load, and the store strips it from the URL afterwards. Push notification clicks use the same link.

### Live task lists

`useLiveTasks(load, filter, deps)`, with one copy in [Projects.tsx](../src/components/chat/Projects.tsx) and one in [mobile/lib/tasks.ts](../mobile/lib/tasks.ts), runs a query and subscribes to `postgres_changes` on `tasks`:

- On INSERT or UPDATE that matches `filter` (for example `project_id=eq.<id>`), it re-fetches the whole query.
- On DELETE (unfiltered, because Supabase can't filter deletes), it drops the task by id.
- My tasks subscribes **unfiltered**, so a task reassigned away from the user also drops out.

The task dialog subscribes to its own channel `task:<id>`. It re-loads on task UPDATE (which checklist and attachment changes also cause), task_comments `*` and task_activity INSERT, and closes to "Task not found" on DELETE.

### Writes

All writes go straight to Supabase from the client; there are no API routes for this feature. RLS and triggers enforce the rules.

| Action | Call |
| --- | --- |
| Create project | `rpc("create_project", { p_name, p_key, p_description, p_members })` |
| Edit project details / archive | `from("projects").update(...)` |
| Delete project | `from("projects").delete()` (cascades to members, tasks, comments, activity) |
| Add people | `from("project_members").insert([...])` |
| Change role | `from("project_members").update({ role })` |
| Remove person / leave | `rpc("remove_project_member", { p_project, p_user })` |
| Create task | `from("tasks").insert(...)` |
| Edit / move task | `from("tasks").update(patch)` |
| Delete task | `from("tasks").delete()` |
| Comment / edit / delete | `from("task_comments").insert / update / delete` |
| Mark notifications read | `from("notifications").update({ read_at })` |

### Assignment notification flow

```mermaid
sequenceDiagram
  participant C as Client
  participant DB as Postgres (tasks_after trigger)
  participant N as notifications table
  participant P as push_to()
  participant E as email_to() via pg_net
  participant API as /api/email/send
  C->>DB: insert/update tasks (assignee_id changed)
  DB->>DB: task_activity rows
  DB->>N: insert task_assigned row
  N-->>C: realtime INSERT (toast / Activity)
  DB->>P: push unless DND
  DB->>E: email_to(assignee, 'task_assigned', data)
  E->>API: POST with X-Push-Secret
  API->>API: render + send via mailer
```

## Data model

All tables and functions below are defined in [20261104020000_projects_tasks.sql](../supabase/migrations/20261104020000_projects_tasks.sql), except where noted. They are all published to `supabase_realtime`.

### Tables

**`projects`**

| Column | Notes |
| --- | --- |
| `id` | uuid PK |
| `company_id` | FK companies, cascade |
| `key` | `^[A-Z][A-Z0-9]{1,9}$`, unique per company, immutable (`projects_guard`) |
| `name` | 1-80 chars after trim |
| `description` | ≤ 2000 chars |
| `lead_id` | FK profiles, set null; must be a project member when changed |
| `created_by` | defaults to `auth.uid()`; immutable |
| `archived` | boolean |
| `column_colors` | board column backgrounds, `{"<status>": "<color>"}`, checked by `valid_column_colors()` |
| `next_number` | next task number; only changed by the tasks trigger |
| `created_at` | immutable |

**`project_members`**: PK `(project_id, user_id)`, `role` (`admin` or `member`, default `member`), `added_by`, `added_at`.

**`tasks`**

| Column | Notes |
| --- | --- |
| `project_id` | FK, cascade; immutable after insert |
| `number` | assigned from `projects.next_number` on insert; immutable; unique per project |
| `title` | 1-300 chars |
| `description` | ≤ 20,000 chars |
| `type` | `task` / `bug` / `story` / `epic` |
| `status` | `todo` / `in_progress` / `in_review` / `done` |
| `priority` | `lowest` … `highest`, default `medium` |
| `assignee_ids`, `assignee_id` | everyone assigned, and the first of them; each must be a project member (checked when added) |
| `start_date`, `due_at`, `remind_minutes` | see [Dates and reminders](#dates-and-reminders) |
| `checklist_total`, `checklist_done` | counted by `tasks_before`; client values are ignored |
| `fields` | [custom field](#custom-fields) values, `{"<field id>": value}`, checked by `clean_task_fields` |
| `attachment_count` | counted by `tasks_extras_before`; client values are ignored |
| `cover_path`, `cover_color` | see [Covers](#covers) |
| `card_color` | see [Task color](#task-color) |
| `reporter_id` | set to `auth.uid()` on insert |
| `due_date` | `date` |
| `labels` | `text[]`, normalised to distinct, lowercased, trimmed, non-empty |
| `estimate` | numeric ≥ 0 (story points) |
| `position` | double; order within a status column (lower first); default is the epoch seconds at insert |
| `completed_at` | server-controlled: set when entering `done`, cleared when leaving, client values ignored |
| `created_at`, `updated_at` | `updated_at` set on every update |

Indexes: `(project_id, status, position)`, and `assignee_id` where `status <> 'done'`.

**`task_comments`**: `task_id`, `user_id` (default `auth.uid()`), `body` (1-10,000 chars), `edited_at`, `created_at`.

**`project_fields`**: `project_id`, `name` (1-60 chars, unique in the project), `kind` (`text`, `number`, `date`, `checkbox`, `select`; fixed), `options` (`[{id, name, color}]`, for `select`), `show_on_card`, `position`.

**`task_attachments`**: `task_id`, `uploaded_by`, `name`, `path` (in the bucket `task-files`), `size`, `type`, `created_at`. Rows are added and deleted, never changed.

**`task_activity`**: one row per field change. Columns: `task_id`, `user_id`, `field` (`field:<name>` for a custom field), `old_value`, `new_value`, `created_at`. It is written only by the trigger; there is no client insert policy.

**`notifications`**, defined in [20261104030000_task_notifications.sql](../supabase/migrations/20261104030000_task_notifications.sql):

| Column | Notes |
| --- | --- |
| `user_id` | recipient |
| `company_id` | used by the clients to show only the current company's notifications |
| `kind` | `task_assigned`, `task_status`, `task_blocked`, `task_due`, `task_overdue`, `project_report` |
| `data` | `project_report`: the period, `{from, to}` |
| `actor_id` | who made the change |
| `task_id` | FK tasks, cascade |
| `title`, `body` | display text |
| `read_at` | the only column a client can change (`notifications_guard` trigger) |

### Helper functions

- `can_access_project(pid)`: true for company admins, or for project members who are still active in the company.
- `can_manage_project(pid)`: true for company admins, or for project admins.
- `task_project(tid)`: returns the task's project id, for comment and activity policies.
- `project_archived(pid)`: whether the project is archived, for the archived guard ([20261224050000_p3_projects.sql](../supabase/migrations/20261224050000_p3_projects.sql)).

### RPCs

- `create_project(p_name, p_key, p_description, p_members)`:
  - Uses the current company (`current_company()`).
  - Rejects guests and invalid or duplicate keys.
  - Inserts the project, with the caller as lead and admin.
  - Adds the requested users as members. Only active company members are added; others are silently skipped.
  - Returns the project id.
- `project_key_taken(p_key)` ([20261224050000_p3_projects.sql](../supabase/migrations/20261224050000_p3_projects.sql)): whether that exact key (trimmed, uppercased) is used in the caller's current company. Returns only a boolean, and `false` for guests and non-members, who can't create projects. It reveals nothing `create_project` didn't already (it has always refused a duplicate key); project rows themselves stay visible only to members and company admins.
- `remove_project_member(p_project, p_user)`:
  - Allowed for managers, and for anyone removing themselves.
  - Refuses to remove the last project admin unless that person is a company admin.
  - Deletes the membership and unassigns the user's non-done tasks in the project.

- `set_task_field(p_task, p_field, p_value)`: sets one custom field, or clears it with null. Runs with the caller's own rights.

### Triggers

| Trigger | Table | Does |
| --- | --- | --- |
| `tasks_before` | tasks (before insert/update) | Numbers new tasks, sets the reporter, pins `number`/`project_id`/`created_at` on update, bumps `updated_at`, checks that the assignee is a project member, maintains `completed_at` (set on entering `done`, cleared on leaving, otherwise the stored value is kept so clients can't forge it; redefined in [20261223040000_p2_projects_canvas.sql](../supabase/migrations/20261223040000_p2_projects_canvas.sql)), normalises labels |
| `project_members_keep_admin` | project_members (before update) | Refuses to demote the project's last admin unless the caller is a company admin; locks the project row so concurrent demotions serialise. [20261223040000_p2_projects_canvas.sql](../supabase/migrations/20261223040000_p2_projects_canvas.sql) |
| `tasks_after` | tasks (after insert/update) | Writes `task_activity` (created, or one row per changed `status`, `priority`, `type`, `assignee`, `title`, `due_date`). On a new assignee, inserts a `notifications` row, calls `push_to` (unless DND) and `email_to`. Replaced in `20261104030000_task_notifications.sql` |
| `tasks_extras_before`, `tasks_fields_after` | tasks | Check custom field values and the cover, count attachments; write custom field changes to `task_activity` |
| `project_fields_before`, `project_fields_after` | project_fields | Check the options and the limit; remove a deleted field or option from the tasks |
| `task_attachments_before`, `task_attachments_after` | task_attachments | Check the file and take its size and type; delete the file with its row, and write the history |
| `task_comments_after` | task_comments (after insert) | Notifies people mentioned, and pushes to the assignees and reporter. `task_comments_after_edit` runs it for an edit, for newly mentioned people only |
| `tasks_archived_guard`, `task_comments_archived_guard` (`archived_project_guard`) | tasks, task_comments (before insert/update/delete) | Refuse a client's writes while the project is archived. Security invoker and limited to the `authenticated`/`anon` roles, so security definer RPCs (`remove_project_member`, `remove_member`) and cascades from deleting the project still work. [20261224050000_p3_projects.sql](../supabase/migrations/20261224050000_p3_projects.sql) |
| `task_comments_before_update` | task_comments | Pins `task_id`/`user_id`/`created_at`, stamps `edited_at` |
| `projects_guard` | projects (before update) | Pins `company_id`/`created_by`/`created_at`, forbids key changes, protects `next_number` from direct updates, checks the lead is a member |
| `notifications_guard` | notifications | Only `read_at` may change |

`email_to(p_user, p_template, p_data)` ([20261104030000_task_notifications.sql](../supabase/migrations/20261104030000_task_notifications.sql)) does nothing unless both `pg_net` and a `push_config` row exist. Otherwise it posts `{to, template, data}` to `<push_config.url>/api/email/send` with header `X-Push-Secret`. Execute is revoked from client roles.

### RLS policies

| Table | Select | Insert | Update | Delete |
| --- | --- | --- | --- | --- |
| projects | `can_access_project` | via `create_project` RPC only | `can_manage_project` | `can_manage_project` |
| project_members | `can_access_project` | `can_manage_project`, and the user is an active company member | `can_manage_project` | via `remove_project_member` RPC only |
| tasks | `can_access_project` | `can_access_project` | `can_access_project` | manager, or reporter with access |
| task_comments | access to the task's project | own `user_id`, with access | own comment | own comment, or project manager |
| task_activity | access to the task's project | trigger only | none | cascade only |
| project_fields | access to the project | managers | managers | managers |
| task_attachments | access to the task's project | access to the task's project | none | the uploader and managers |
| notifications | own | trigger only | own (`read_at` only) | own |

`remove_member` in [20261104040000_remove_users.sql](../supabase/migrations/20261104040000_remove_users.sql) also deletes the removed user's `project_members` rows for that company.

## API routes

This feature has no routes of its own. It uses one shared route:

| Method | Path | Auth | Body | Response |
| --- | --- | --- | --- | --- |
| POST | [`/api/email/send`](../src/app/api/email/send/route.ts) | Header `X-Push-Secret` must equal `PUSH_SECRET` (called by the database, never by browsers) | `{ "to": "...", "template": "task_assigned", "data": { actor, assignee, key, title, description, project, company, type, priority, status, due_date, path, app_url } }` | `{ sent: 1 }`; 403 `forbidden`; 503 `email_not_configured`; 400 `invalid_recipient` / `unknown_template`; 502 `send_failed` |

The `task_assigned` email has:

- Subject: "<actor> assigned you <KEY>: <title>".
- Rows for Project · Company, Type, Priority, Status and Due (when set).
- The description, quoted up to 1000 characters (the database sends up to 2000).
- An "Open task" button linking to `<app_url>/?task=<id>`.

## Configuration

| Item | Purpose |
| --- | --- |
| `PUSH_SECRET` | Shared secret between `push_config.secret` in the database and the web server; required for assignment emails and pushes |
| `push_config` row (`url`, `secret`) | Tells the database where the web app lives; see [20261103000000_push_notifications.sql](../supabase/migrations/20261103000000_push_notifications.sql) and [Notifications](notifications.md) |
| `pg_net` extension | Required for `email_to` and push; without it emails are silently skipped |
| Mail provider env (see [Email](email.md)) | `/api/email/send` returns 503 when mail isn't configured |

Projects and tasks are included on every plan; [src/lib/plans.ts](../src/lib/plans.ts) lists "Projects and task tracker" and "Comments, change history and My tasks" as available on all plans. There are no per-plan limits on projects or tasks.

## Platform differences

| Area | Web / desktop | Mobile (Expo) |
| --- | --- | --- |
| Entry points | Sidebar *Projects* section, *Tasks* rail button, Activity feed, toasts, `?task=` links | Home tab shortcuts "Projects" (`/projects`) and "My tasks" (`/tasks`); Activity tab; push opens `/task/<id>` ([mobile/lib/push.ts](../mobile/lib/push.ts)) |
| Board | Four columns side by side, drag and drop, quick add per column, board/list toggle | One status at a time via segmented tabs with counts; column colors show behind the list but are set on the web; no drag; the status chip on each row (`TaskRow`) moves the task and sets `position` to now, so it goes to the end of the new column |
| List view | Sortable table | Not available; rows only |
| Filters | Search, assignee avatars, Unassigned, Only my tasks, type | Search, assignee avatars, Unassigned, type chips; no "Only my tasks" |
| My tasks | Table or cross-project board | Open rows plus a collapsible Done section; no board |
| Task detail | Modal; description edited with Save/Cancel, with a conflict warning if someone else saved meanwhile | Full screen; title and description save on blur (the description shows formatted until **Edit description** is tapped); status, priority, type and assignee via `Choice` pickers |
| Dates | Date and time inputs, saved on blur/Enter/close | `WhenPicker` (native pickers), saved as they are picked |
| Labels | Lowercased; spaces kept | Lowercased; spaces replaced by `-` |
| Story points | Number input, min 0 (DB check) | Decimal pad; negative or invalid values are clamped to 0 |
| Custom fields | Filled in on tasks; set up in Project settings | Filled in on tasks only |
| Project settings | People, Details, Fields and Automation tabs; Details visible but disabled for non-managers | Details tab only shown to managers; delete requires typing the key into a field |
| Errors on board/list moves | `taskError` hint via `showAlert` | Raw `alert(error.message)` (no hint) on the board and My tasks; `taskError` in the task screen and new-task form |
| New project | Key needs ≥ 2 chars to enable Create | Create is enabled with any non-empty key (the DB still enforces 2-10) |

The desktop (Electron) app loads the web app, so it behaves like the web. See [Desktop app](desktop-app.md) and [Mobile app](mobile-app.md).

## Code map

- [Projects.tsx](../src/components/chat/Projects.tsx): every web UI for the feature: `ProjectsView`, `ProjectList`, `CreateProject`, `ProjectBoard`, `Board`, `TaskCard`, `QuickAdd`, `TaskTable`, `CreateTask`, `TaskDialog`, `Comments`, `History`, `ProjectSettings`, `MyTasksView`, `SidebarProjects`, and the shared constants `STATUSES` and `TypeIcon`.
- [store.tsx](../src/components/chat/store.tsx): `projects`, `reloadProjects`, `openProject`, `openTask`, `?task=` link handling, `notifications` loading, toasts and `markNotificationsRead`.
- [Chat.tsx](../src/components/chat/Chat.tsx): renders the views and `TaskDialog`, the *Tasks* rail button, and the Activity feed that merges task notifications with mentions.
- [src/lib/supabase.ts](../src/lib/supabase.ts): `Project`, `Task`, `TaskComment`, `TaskActivity` and `AppNotification` types; `isAdmin`.
- [src/app/api/email/send/route.ts](../src/app/api/email/send/route.ts): the `task_assigned` email template and sender.
- [20261104020000_projects_tasks.sql](../supabase/migrations/20261104020000_projects_tasks.sql): tables, RLS, RPCs and triggers.
- [20261104030000_task_notifications.sql](../supabase/migrations/20261104030000_task_notifications.sql): the `notifications` table, `email_to`, and the updated `tasks_after`.
- [20261104040000_remove_users.sql](../supabase/migrations/20261104040000_remove_users.sql): removing a company member also removes their project memberships.
- [20261223040000_p2_projects_canvas.sql](../supabase/migrations/20261223040000_p2_projects_canvas.sql): server-owned `completed_at` in `tasks_before`, the `project_members_keep_admin` trigger.
- [Automation.tsx](../src/components/chat/Automation.tsx), [Reports.tsx](../src/components/chat/Reports.tsx): rules, templates and reports.
- [20261231140000_task_details.sql](../supabase/migrations/20261231140000_task_details.sql): several assignees, start date, due time, reminders, label colors and checklists. Shared parts of the UI are in [TaskDetails.tsx](../src/components/chat/TaskDetails.tsx) and [mobile/components/TaskDetails.tsx](../mobile/components/TaskDetails.tsx)
- [20261231150000_task_fields_files.sql](../supabase/migrations/20261231150000_task_fields_files.sql): custom fields, attachments and covers. The UI is in [TaskFields.tsx](../src/components/chat/TaskFields.tsx) and [TaskFiles.tsx](../src/components/chat/TaskFiles.tsx), and in the files of the same names in [mobile/components](../mobile/components).
- [20261231160000_task_file_limit.sql](../supabase/migrations/20261231160000_task_file_limit.sql): the 1 MB limit for each attachment.
- [20270101030000_task_card_colors.sql](../supabase/migrations/20270101030000_task_card_colors.sql): task colors. The picker is `CardColorPicker` in [TaskFiles.tsx](../src/components/chat/TaskFiles.tsx), and in the file of the same name in [mobile/components](../mobile/components).
- [20270101010000_board_column_colors.sql](../supabase/migrations/20270101010000_board_column_colors.sql): board column colors. The picker is [ColumnColor.tsx](../src/components/chat/ColumnColor.tsx).
- [20270101000000_task_comment_mentions.sql](../supabase/migrations/20270101000000_task_comment_mentions.sql): mentions in comments. The UI is in [TaskMentions.tsx](../src/components/chat/TaskMentions.tsx), and in the file of the same name in [mobile/components](../mobile/components).
- [20261231100000_message_tasks.sql](../supabase/migrations/20261231100000_message_tasks.sql), [20261231110000_task_automation.sql](../supabase/migrations/20261231110000_task_automation.sql), [20261231120000_project_analytics.sql](../supabase/migrations/20261231120000_project_analytics.sql): tasks from messages, automation, reports.
- [mobile/lib/tasks.ts](../mobile/lib/tasks.ts): shared labels, colors, `suggestKey`, `canManage`, `writableProjects` and `useLiveTasks` for mobile.
- [mobile/app/projects.tsx](../mobile/app/projects.tsx): the project list.
- [mobile/app/project/[id].tsx](../mobile/app/project/[id].tsx): a project's board (one status tab at a time).
- [mobile/app/project-settings/[id].tsx](../mobile/app/project-settings/[id].tsx): people and details.
- [mobile/app/new-project.tsx](../mobile/app/new-project.tsx): create a project.
- [mobile/app/tasks.tsx](../mobile/app/tasks.tsx): My tasks.
- [mobile/app/task/[id].tsx](../mobile/app/task/[id].tsx): task detail, comments and history.
- [mobile/app/new-task.tsx](../mobile/app/new-task.tsx): create a task (`?p=` project, `?s=` status).
- [mobile/components/TaskRow.tsx](../mobile/components/TaskRow.tsx): a task row with a status chip.
- [mobile/components/WhenPicker.tsx](../mobile/components/WhenPicker.tsx): native date/time picker.
- [mobile/components/PeoplePicker.tsx](../mobile/components/PeoplePicker.tsx): people search used to add project members.
- [mobile/lib/format.ts](../mobile/lib/format.ts): the mobile `taskError` hint.

## Limitations and notes

- **History covers status, priority, type, assignees, title, start date, due date and time, blocked, custom fields and attachments only.** Changes to the description, labels, checklists, cover, reminder, story points and position are not recorded.
- **Comments are not saved under Activity** and are not emailed; they only push to the assignees and reporter. Mentions in them are saved.
- **Templates, rules, reports and custom fields are managed on the web and desktop only.** Their notifications arrive on mobile too.
- **Assignment emails ignore Do Not Disturb**, and there is no per-user email opt-out. Only the push is DND-gated.
- **`reporter_id` is not pinned on update.** `tasks_before` protects `number`, `project_id` and `created_at`, but any project member could change `reporter_id` through the API. Because the reporter may delete a task, that could let a member gain delete rights on a task they didn't create.
- Two people changing a task's assignees or labels at the same moment: the last one to save wins.
- Comments are plain text apart from mentions. Descriptions have no mentions, and neither takes attachments; files are attached to the task itself.
- Type is a label only; there is no epic → story hierarchy, no sprints and no custom statuses.
- Project list counts (`ProjectList`, mobile `projects.tsx`) fetch every task row of every visible project with no limit (and the web list refetches them on every task change). Large companies could hit the PostgREST row cap, and the counts would then be incomplete.
- My tasks shows at most 500 tasks per tab.
- Board drag and drop uses HTML5 drag events, which don't work with touch on mobile browsers. The mobile app uses status chips instead.
- Optimistic board/list updates are not rolled back on error (only the task dialog rolls back). The next realtime refresh corrects the view.
- `useLiveTasks` re-fetches the whole list on every matching insert or update, which is simple but chatty for busy projects.
- Mobile `TaskRow` shows `#<number>` instead of `KEY-<number>` when no project is passed.
