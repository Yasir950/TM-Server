import type { Metadata } from "next";
import Link from "next/link";
import { APP_NAME } from "@/lib/brand";
import { ForwardArrow, type IconName } from "@/components/icons";
import { SIGN_UP, btnPrimary, btnOutline, Eyebrow, FeatureIcon, CtaBand } from "@/components/site/Site";

export const metadata: Metadata = {
  title: "Features",
  description: `Everything in ${APP_NAME}: a project and task tracker, channels, threads, Meet calls, canvases, clips, AI summaries and writing help, employee tracking, workflows, webhooks, multiple workspaces, email-code sign-in and admin controls, on web, desktop and mobile.`,
};

type Group = { id: string; eyebrow: string; title: string; intro: string; items: [IconName, string, string][] };

const groups: Group[] = [
  {
    id: "tasks",
    eyebrow: "Task management",
    title: "Track every task from to do to done",
    intro: "Give each project a board, break the work into tasks and keep the discussion on the task where everyone can find it.",
    items: [
      ["kanban", "Kanban boards", "Drag tasks between To do, In progress, In review and Done, and see what's blocked at a glance."],
      ["list", "List view and filters", "Switch to a list and filter by assignee, priority, type or label to find the work that matters."],
      ["check", "Tasks, bugs, stories and epics", "Every task gets a key like WEB-12, a type, a priority, labels, an estimate and a due date."],
      ["users", "Owners and project teams", "Add people to a project, give each task an owner, and see everything on your plate in My tasks."],
      ["bell", "Assignment notifications", "People are notified the moment a task is assigned to them, and overdue work is flagged."],
      ["messages", "Comments and history", "Discuss the work on the task itself, with a full history of who changed what and when."],
    ],
  },
  {
    id: "messaging",
    eyebrow: "Messaging",
    title: "Conversations that stay organized",
    intro: "Channels keep work out in the open; threads and DMs keep the side conversations tidy.",
    items: [
      ["messages", "Public and private channels", "Create channels for teams, projects and topics. Browse, join, star, mute and set a topic for each."],
      ["dms", "Direct and group messages", "Message one person or a group of up to nine, keep notes, links and drafts in a DM with yourself, and turn a group DM into a private channel when it outgrows it."],
      ["unread", "Threads", "Reply in a side panel without derailing the channel. Follow threads and see unread replies in one view."],
      ["at", "Mentions and reactions", "@mention people with autocomplete, react with any emoji, and format messages with rich text and code."],
      ["search", "Search, pins and saved items", "Find any message, pin the important ones to the channel, and save others for later."],
      ["bell", "Notifications that respect focus", "Choose all messages or mentions only per conversation, set a status and turn on Do Not Disturb."],
    ],
  },
  {
    id: "meet",
    eyebrow: "Meet",
    title: "Calls without the meeting links",
    intro: "Every channel and DM can start a Meet: voice, video and screen sharing, right next to the conversation.",
    items: [
      ["video", "Voice and video calls", "Start a call in any conversation and see who's already in it before you join. 1:1 or up to 3 people on Free, up to 10 people on Pro."],
      ["monitorUp", "Screen sharing", "Share a window or your whole screen to walk the team through work."],
      ["hand", "Reactions and raised hands", "React without unmuting and raise a hand to take your turn."],
      ["calendar", "Scheduled meetings", "Book a Meet for a set time. When it starts, everyone invited gets rung in and the channel is notified. On Pro."],
      ["bell", "Calls that find you", "Incoming calls ring on phones and in the desktop app, even when it's closed to the tray."],
      ["phone", "Ring someone directly", "Call a teammate from a DM and it rings like a phone, with a missed-call notice if they can't pick up."],
    ],
  },
  {
    id: "collaborate",
    eyebrow: "Collaboration",
    title: "Share more than messages",
    intro: "Files, voice and video clips, and living documents all sit with the conversation they belong to.",
    items: [
      ["list", "Canvases", "Each channel has a shared canvas for plans, specs and checklists that the whole team edits."],
      ["mic", "Voice and video clips", "Record a quick clip instead of typing a long message, with a waveform and seekable playback."],
      ["plus", "Files and images", "Drag, drop or paste files with inline image previews. Files are stored privately behind signed links."],
      ["link", "Link previews", "Links unfurl into rich previews so people know what they're clicking."],
      ["clock", "Reminders", "Ask to be reminded about a message or task, and it shows up in your own DM at the right time. On Pro."],
      ["pencil", "Drafts that follow you", "Unsent messages are kept per conversation, so you can switch away and come back."],
    ],
  },
  {
    id: "automate",
    eyebrow: "Automation and integrations",
    title: "Connect the tools you already use",
    intro: "Bring updates in from other systems, send events out, and let workflows handle the repetitive parts.",
    items: [
      ["wrench", "Workflows", "Reply automatically when someone joins a channel or a message mentions a keyword, mentioning whoever triggered it."],
      ["send", "Incoming webhooks", "Post into any channel from your CI, monitoring or CRM with a single HTTP request."],
      ["code", "Rich bot messages", "Format webhook messages with headers, sections, images, context and link buttons."],
      ["codeBlock", "Events API", "Receive signed callbacks when messages are posted, channels are created or people join, and build your own integrations."],
      ["type", "Slash commands", "Type /remind, /status, /dnd, /invite, /summarize and more to get things done without leaving the keyboard."],
      ["zap", "AI summaries and writing help", "Summarize a channel or thread to catch up fast, limited to the messages you can see, or have AI improve, shorten or retone your draft before you send it."],
    ],
  },
  {
    id: "tracking",
    eyebrow: "Employee tracking",
    title: "Know how the work day went",
    intro: "For remote and hybrid teams on Pro: screenshots and active time from the people you choose, captured by the Windows and macOS desktop apps, and never in secret.",
    items: [
      ["monitor", "Screenshots while people work", "The desktop app captures every screen every 5, 10, 15, 20, 30 or 60 minutes, only while a tracked member is active."],
      ["clock", "Active and idle time", "Activity is checked every 15 seconds, so each screenshot shows how much of the interval was active and each day adds up to real hours."],
      ["users", "Choose who is tracked", "Owners and admins turn tracking on in Admin and pick members one by one, or track everyone."],
      ["calendar", "Daily review and summary email", "Browse any day by member and hour, open each screenshot full size, and get a daily email with everyone's hours."],
      ["eye", "Transparent for your team", "Tracked members get a notification and a banner, can see their own screenshots, and the tray shows whenever tracking is on."],
      ["trash", "Deleted on schedule", "Screenshots are stored privately and deleted automatically after 7 days to a year, as you choose. Admins can delete any of them sooner."],
    ],
  },
  {
    id: "platforms",
    eyebrow: "Web, desktop and mobile",
    title: "The same workspace on every device",
    intro: "Your messages, calls and tasks stay in sync whether you're in the browser, at your desk or on your phone.",
    items: [
      ["home", "In any browser", "Use the full app in Chrome, Edge, Firefox or Safari, with notifications even when the tab is closed."],
      ["monitor", "Desktop for Windows and macOS", "Stays in the tray, opens at login, rings for calls over other apps, shows an unread badge and updates itself."],
      ["phone", "Native iPhone and Android app", "Channels, DMs, calls with a native ring screen, meetings, projects, admin tools and push notifications."],
      ["lock", "Sign in with an emailed code", "Enter a one-time code we email you. The desktop and mobile apps sign in through your browser, and already signed-in browsers just tap Continue."],
      ["users", "One account, many workspaces", "Pick a workspace after signing in and switch from the menu. Unread dots tell you when another workspace needs you."],
      ["bell", "Calls and alerts that reach you", "Incoming calls and scheduled meetings ring on your phone and desktop, even when the app is closed."],
    ],
  },
  {
    id: "admin",
    eyebrow: "Admin and security",
    title: "Admin controls, built in",
    intro: "Everything an organization needs to run its workspace and keep information where it belongs.",
    items: [
      ["users", "Multiple workspaces", "Each company has its own members, channels, projects and plan. One account can belong to several and switch between them."],
      ["lock", "Secure, bot-checked sign-in", "Sign-in and sign-up use one-time codes sent by email, behind a Cloudflare bot check that keeps automated sign-ups out."],
      ["userPlus", "Invites, guests and domains", "Invite by email, CSV or link, approve join requests, add guests on Pro, and let people with your company email domain join automatically."],
      ["shield", "Roles", "Owners, admins, members and guests, enforced by row-level security in the database rather than only in the app."],
      ["wrench", "SCIM 2.0 provisioning", "Create, update and deactivate users automatically from your identity provider."],
      ["eyeOff", "Data loss prevention", "Pattern rules that block or redact sensitive content before it's saved."],
      ["clock", "Message retention", "Set a retention window for each workspace. Pinned messages are kept."],
      ["list", "Audit log", "A record of administrative changes across the workspace."],
      ["settings", "Admin on any device", "Manage members, your plan, retention, workflows, DLP and the audit log from the web, desktop or mobile app."],
    ],
  },
];

export default function Features() {
  return (
    <>
      <section className="border-b border-zinc-200 bg-gradient-to-b from-tm-blue-light/70 to-tm-card">
        <div className="mx-auto max-w-7xl px-4 pt-20 pb-16 text-center sm:px-6 sm:pt-24 lg:px-8">
          <Eyebrow>Features</Eyebrow>
          <h1 className="mx-auto mt-4 max-w-3xl text-4xl font-bold tracking-tight sm:text-6xl">Everything your team needs to work together</h1>
          <p className="mx-auto mt-6 max-w-2xl text-lg leading-8 text-zinc-600">
            From quick questions to face-to-face calls, {APP_NAME} has the tools for the way your team works.
          </p>
          <div className="mt-9 flex flex-col justify-center gap-3 sm:flex-row">
            <Link href={SIGN_UP} className={`group ${btnPrimary}`}>
              Get started <ForwardArrow />
            </Link>
            <Link href="/download" className={btnOutline}>
              Download the app
            </Link>
          </div>
          <nav className="mx-auto mt-12 flex max-w-3xl flex-wrap justify-center gap-2">
            {groups.map((g) => (
              <a
                key={g.id}
                href={`#${g.id}`}
                className="rounded-full border border-zinc-200 bg-tm-card px-4 py-2 text-sm font-medium text-zinc-700 transition hover:border-tm-blue hover:text-tm-blue"
              >
                {g.eyebrow}
              </a>
            ))}
          </nav>
        </div>
      </section>

      {groups.map((g, i) => (
        <section key={g.id} id={g.id} className={`scroll-mt-16 py-20 ${i % 2 ? "bg-tm-surface" : ""}`}>
          <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
            <div className="max-w-2xl">
              <Eyebrow>{g.eyebrow}</Eyebrow>
              <h2 className="mt-3 text-3xl font-bold tracking-tight sm:text-4xl">{g.title}</h2>
              <p className="mt-4 text-lg text-zinc-600">{g.intro}</p>
            </div>
            <div className="mt-12 grid gap-x-10 gap-y-10 sm:grid-cols-2 lg:grid-cols-3">
              {g.items.map(([icon, title, body]) => (
                <div key={title}>
                  <FeatureIcon name={icon} tone={i % 2 ? "green" : "blue"} />
                  <h3 className="mt-4 text-lg font-semibold">{title}</h3>
                  <p className="mt-2 leading-7 text-zinc-600">{body}</p>
                </div>
              ))}
            </div>
          </div>
        </section>
      ))}

      <CtaBand />
    </>
  );
}
