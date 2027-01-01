"use client";

import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { supabase, displayName, withMentionNames, activeStatus, inDnd, isAdmin, can, meetingLive, mentionsMe, NOTIFICATION_LABEL, type Channel, type Message, type Profile } from "@/lib/supabase";
import { dayLabel, fullDate, plainText, timeOf } from "@/lib/format";
import { Avatar, Logo, Mark, RowSkeleton, StatusBadge, dndTitle, useExpiry } from "../ui";
import { InCallIcon } from "./InCall";
import { dmClosed, isSelfDm, useChat, useCloseDm, type ChatTab, type Toast } from "./store";
import { draftKey, readDraft, useDraftChannels } from "./drafts";
import ChannelView from "./ChannelView";
import ThreadPanel from "./ThreadPanel";
import { BrowseChannels, ChannelDetails, CreateChannel, NewDM } from "./Modals";
import { QuickSwitcher, RemindersView, SavedView, SearchView, StatusModal, ThreadsView } from "./Views";
import AdminView from "./Admin";
import { PlanIntent } from "./Plan";
import TrackingView, { ActivityTracker } from "./Tracking";
import SuperAdminView from "./SuperAdmin";
import { SupportModal } from "./Security";
import { PlanBanner, UpgradePrompt } from "./Upgrade";
import { CompanyLogo, CompanySwitcher, CompanyView, InviteFromUrl, MemberCard, MembersView, Onboarding, ProfileModal, WorkspacePicker } from "./Company";
import Huddle, { HuddleElsewhere, IncomingHuddle } from "./Huddle";
import { MeetingsView, useNow } from "./Meetings";
import { canSeeReports, ReportsView } from "./Reports";
import { MyTasksView, ProjectsView, SidebarProjects, TaskDialog } from "./Projects";
import { ChannelIcon, Icon, type IconName } from "../icons";
import { APP_NAME, CALL, DESKTOP_AUTO_UPDATE_SINCE, DESKTOP_RELEASE } from "@/lib/brand";
import { enablePush, signOut } from "@/lib/push";
import { isAdminLocation } from "@/lib/domains";
import { setThemePref, useResolvedTheme, useThemePref, type ThemePref } from "@/lib/theme";

export default function Chat() {
  const { activeId, setActive, thread, view, huddle, setHuddle, company, superAdmin, needsPick, memberCard, showMember, members, channels, channelDetails, channelDetailsTab, showChannelDetails, taskId, reportRange, tab, setTab, setView } = useChat();
  const [switcher, setSwitcher] = useState(false);
  const [adminWorkspace, setAdminWorkspace] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [sidebarWidth, setSidebarWidth] = useState(() => {
    if (typeof window === "undefined") return SIDEBAR_DEFAULT_WIDTH;
    const savedWidth = Number(localStorage.getItem("tm-sidebar-width"));
    return Number.isFinite(savedWidth) && savedWidth > 0
      ? Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, savedWidth))
      : SIDEBAR_DEFAULT_WIDTH;
  });
  const [sidebarViewportWidth, setSidebarViewportWidth] = useState<number | null>(() =>
    typeof window === "undefined" ? null : window.innerWidth,
  );
  const [sidebarResizing, setSidebarResizing] = useState(false);
  // This member is tracked by the activity tracker (components/chat/Tracking.tsx), so the rail lists it for them too
  const [tracked, setTracked] = useState(false);
  const isAdminHost = isAdminLocation(window.location);

  useEffect(() => {
    const measure = () => setSidebarViewportWidth(window.innerWidth);
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setSwitcher((s) => !s);
      }
      // Ctrl/Cmd+G: the search box, as in Slack (its "Ctrl K" chip used to open the switcher instead of searching)
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "g") {
        const box = document.getElementById("message-search");
        if (!box || document.querySelector('[role="dialog"]')) return;
        e.preventDefault();
        (box as HTMLInputElement).select();
      }
      // Alt+Up/Down: the previous or next conversation in the order the sidebar shows them right now, so a
      // collapsed section's hidden rows and closed DMs are skipped just as they are on screen
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
        if (e.defaultPrevented || document.querySelector('[role="dialog"]')) return;
        const items = Array.from(document.querySelectorAll<HTMLElement>("#conversation-sidebar [data-conversation]"));
        if (!items.length) return;
        e.preventDefault();
        const i = items.findIndex((el) => el.getAttribute("aria-current") === "page");
        const next = items[i < 0 ? (e.key === "ArrowDown" ? 0 : items.length - 1) : i + (e.key === "ArrowDown" ? 1 : -1)]?.dataset.conversation;
        if (next) setActive(next);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setActive]);

  // A mentioned name opens that person's profile. Messages and canvases are rendered as HTML, so the clicks are caught here.
  useEffect(() => {
    const open = (e: MouseEvent | KeyboardEvent) => {
      if (e instanceof KeyboardEvent && e.key !== "Enter" && e.key !== " ") return;
      const id = (e.target as Element | null)?.closest?.<HTMLElement>(".tm-mention[data-user]")?.dataset.user;
      if (!id || !members[id]) return;
      // Dragging across a name to select it isn't a click on it
      if (e.type === "click" && window.getSelection()?.isCollapsed === false) return;
      // Space would scroll, and a click in a canvas checklist would also tick its box
      e.preventDefault();
      showMember(id);
    };
    document.addEventListener("click", open);
    document.addEventListener("keydown", open);
    return () => {
      document.removeEventListener("click", open);
      document.removeEventListener("keydown", open);
    };
  }, [members, showMember]);

  if (isAdminHost && !superAdmin)
    return <div className="flex h-full items-center justify-center bg-tm-card p-6 text-center text-sm text-red-600">Super-admin access is required for this domain.</div>;
  // The admin host opens the platform overview until a super admin explicitly opens a company.
  if (superAdmin && (!company || (isAdminHost && !adminWorkspace)))
    return (
      <>
        <SuperAdminView standalone onOpenWorkspace={isAdminHost ? () => setAdminWorkspace(true) : undefined} />
        <InviteFromUrl />
      </>
    );
  // Several workspaces and none launched since signing in: choose one first
  if (needsPick)
    return (
      <>
        <WorkspacePicker />
        <InviteFromUrl />
      </>
    );
  if (!company)
    return (
      <>
        <Onboarding />
        <InviteFromUrl />
      </>
    );

  // Phones show one pane at a time, like Slack mobile: the tab list, or the open conversation/view (or its thread) full screen
  // The right pane (thread, profile or channel details) docks beside main and narrows it; below lg (xl for the wide
  // channel details) it takes main's place
  const detailsChannel = channelDetails ? channels[channelDetails] : undefined;
  const pane = thread ? (
    <ThreadPanel key={thread.id} messageId={thread.id} channelId={thread.channelId} />
  ) : detailsChannel ? (
    <ChannelDetails key={`${detailsChannel.id}:${channelDetailsTab}`} channel={detailsChannel} initialTab={channelDetailsTab} onClose={() => showChannelDetails(null)} />
  ) : memberCard && members[memberCard] ? (
    <MemberCard key={memberCard} />
  ) : null;
  const open = !!(activeId || view || pane);
  const mobileList = open ? "hidden md:flex" : "flex";
  const rightPaneWidth = detailsChannel ? 460 : 400;
  // The wide details pane would squeeze the conversation to ~280px on a 1024px window, so it docks from xl instead
  const dockWidth = detailsChannel ? 1280 : 1024;
  const sidebarMaxWidth =
    sidebarViewportWidth === null
      ? SIDEBAR_MAX_WIDTH
      : Math.max(
          SIDEBAR_MIN_WIDTH,
          Math.min(SIDEBAR_MAX_WIDTH, sidebarViewportWidth - RAIL_WIDTH - MAIN_MIN_WIDTH - (pane && sidebarViewportWidth >= dockWidth ? rightPaneWidth : 0)),
        );
  // Back to the full console on the admin host; elsewhere (or during a call, which leaving the workspace would end)
  // it opens as a view here
  const openConsole = () => (isAdminHost && !huddle ? setAdminWorkspace(false) : setView("platform"));
  const visibleSidebarWidth = Math.min(sidebarWidth, sidebarMaxWidth);
  const sidebarCollapsed = !sidebarOpen && (sidebarViewportWidth === null || sidebarViewportWidth >= 768);

  return (
    <div className="tm-app flex flex-col overflow-hidden bg-tm-rail pt-[env(safe-area-inset-top)]">
      <a href="#main" className="tm-skip">
        Skip to conversation
      </a>
      <DesktopUpdateBar />
      <ActivityTracker onTracked={setTracked} />
      <TopBar
        onSwitcher={() => setSwitcher(true)}
        onToggleSidebar={() => {
          setSidebarOpen((open) => !open);
          setSidebarResizing(false);
        }}
        sidebarOpen={sidebarOpen}
        className={mobileList}
      />
      <PlanBanner key={company.id} />
      <div className="flex min-h-0 flex-1 flex-col-reverse md:flex-row">
        <Rail tab={tab} onTab={setTab} onConsole={openConsole} className={mobileList} tracked={tracked} />
        <div className="flex min-h-0 min-w-0 flex-1">
          <Sidebar tab={tab} onConsole={openConsole} className={mobileList} collapsed={sidebarCollapsed} width={visibleSidebarWidth} resizing={sidebarResizing} />
          {sidebarOpen && (
            <div className="relative hidden w-0 shrink-0 md:block">
              <SidebarResizeHandle
                width={visibleSidebarWidth}
                minWidth={SIDEBAR_MIN_WIDTH}
                maxWidth={sidebarMaxWidth}
                resizing={sidebarResizing}
                onResize={setSidebarWidth}
                onCommit={(width) => localStorage.setItem("tm-sidebar-width", String(width))}
                onInteractionChange={setSidebarResizing}
              />
            </div>
          )}
          <main
            id="main"
            tabIndex={-1}
            className={`@container focus:outline-none min-w-0 flex-1 flex-col overflow-hidden bg-tm-card md:rounded-tl-[2px] max-md:pb-[env(safe-area-inset-bottom)] ${
              pane ? (detailsChannel ? "hidden xl:flex" : "hidden lg:flex") : open ? "flex" : "hidden md:flex"
            }`}
          >
            {view === "threads" ? <ThreadsView /> : view === "saved" ? <SavedView /> : view === "search" ? <SearchView /> : view === "reminders" ? <RemindersView /> : view === "meetings" ? <MeetingsView /> : view === "projects" ? <ProjectsView /> : view === "tasks" ? <MyTasksView /> : view === "reports" ? <ReportsView key={reportRange?.from} range={reportRange} /> : view === "admin" ? <AdminView /> : view === "tracking" ? <TrackingView /> : view === "platform" && superAdmin ? <SuperAdminView onOpenWorkspace={isAdminHost ? () => setAdminWorkspace(true) : undefined} /> : view === "members" ? <MembersView /> : view === "company" ? <CompanyView key={company.id} /> : activeId ? <ChannelView key={activeId} channelId={activeId} /> : <Empty />}
          </main>
          {pane}
        </div>
      </div>
      {switcher && <QuickSwitcher onClose={() => setSwitcher(false)} />}
      {taskId && <TaskDialog key={taskId} />}
      {huddle && <Huddle key={huddle} channelId={huddle} onLeave={() => setHuddle(null)} />}
      <HuddleElsewhere />
      <IncomingHuddle />
      <InviteFromUrl />
      <PlanIntent />
      <UpgradePrompt />
      <Toasts />
    </div>
  );
}

// In-app notification cards for new DMs, mentions (including @everyone) and thread replies.
// Top right, under the header: at the bottom they sat over the message box's Send button. The region stays mounted
// (empty) so screen readers announce cards as they arrive; a live region added with its content is often skipped.
function Toasts() {
  const { toasts, dismissToast, profiles } = useChat();
  return (
    <div className="fixed top-[calc(7.5rem+env(safe-area-inset-top))] right-4 z-50 flex w-[min(22rem,calc(100vw-2rem))] flex-col gap-2" aria-live="polite">
      {toasts.map((t) => (
        <ToastCard key={t.id} toast={t} from={t.from ? profiles[t.from] : undefined} onDismiss={dismissToast} />
      ))}
    </div>
  );
}

// Goes away by itself after its time, but not while the pointer or keyboard focus is on it: a card used to vanish
// mid-read or just as it was clicked
function ToastCard({ toast: t, from, onDismiss }: { toast: Toast; from?: Profile; onDismiss: (id: string) => void }) {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (held) return;
    const timer = setTimeout(() => onDismiss(t.id), t.ttl ?? 7000);
    return () => clearTimeout(timer);
  }, [held, t.id, t.ttl, onDismiss]);
  return (
    <div
      onMouseEnter={() => setHeld(true)}
      onMouseLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget) && setHeld(false)}
      className="tm-pop tm-float tm-toast flex items-start gap-3 rounded-2xl bg-tm-card p-3"
    >
      <button
        onClick={() => {
          t.onOpen();
          onDismiss(t.id);
        }}
        className="flex min-w-0 flex-1 items-start gap-3 text-left"
      >
        {t.from ? <Avatar profile={from} size={36} /> : <Mark size={36} className="rounded-[30%]" />}
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-semibold text-zinc-900">{t.title}</span>
          <span className="line-clamp-2 text-sm text-zinc-600">{t.body}</span>
        </span>
      </button>
      <button onClick={() => onDismiss(t.id)} title="Dismiss" aria-label="Dismiss notification" className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-zinc-400 transition hover:bg-tm-surface hover:text-zinc-700">
        <Icon name="x" size={14} />
      </button>
    </div>
  );
}

function Empty() {
  const { me, company, plan } = useChat();
  const dark = useResolvedTheme() === "dark";
  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  return (
    <div className="tm-fade flex flex-1 flex-col items-center justify-center gap-4 text-zinc-500">
      {plan?.branding && company?.logo_url ? <CompanyLogo company={company} size={56} /> : <Logo height={56} light={dark} />}
      <h2 className="text-xl font-semibold text-zinc-900">
        {greeting}, {displayName(me).split(" ")[0]}
      </h2>
      <p className="text-sm">Pick a channel or start a direct message.</p>
      <p className="text-xs text-zinc-400">
        Tip: press <kbd className="rounded-md border border-tm-line bg-tm-surface px-1.5 py-0.5 font-mono">{MOD_KEY} K</kbd> to jump anywhere
      </p>
    </div>
  );
}

function TopBar({ onSwitcher, onToggleSidebar, sidebarOpen, className }: { onSwitcher: () => void; onToggleSidebar: () => void; sidebarOpen: boolean; className: string }) {
  const { setView, query, canGoBack, canGoForward, goBack, goForward } = useChat();
  const [draft, setDraft] = useState({ query, text: query });
  const q = draft.query === query ? draft.text : query;
  const windowControls = window.workchime?.windowControls;
  const desktopTitlebar = !!windowControls;
  const [maximized, setMaximized] = useState(false);

  useEffect(() => {
    const controls = window.workchime?.windowControls;
    if (!controls) return;
    const unsubscribe = controls.onMaximized(setMaximized);
    controls.isMaximized().then(setMaximized);
    return unsubscribe;
  }, []);

  return (
    <header className={`${className} ${desktopTitlebar ? "tm-desktop-titlebar" : ""} mt-2 mb-2 h-10 shrink-0 items-center gap-2 bg-tm-rail px-2 md:gap-3 md:px-3`}>
      {/* Lines up over the 64px rail on desktop. Its divider covers the bar's own margins too, so it meets the rail's in one line */}
      <span className="relative z-10 flex shrink-0 items-center justify-center md:-ml-3 md:w-16 md:self-stretch md:after:absolute md:after:-inset-y-2 md:after:right-0 md:after:w-px md:after:bg-tm-rail-tint/15">
        <Mark size={32} className="rounded-[25%]" animated />
      </span>
      <div className="min-w-0 shrink-0 sm:max-w-[38vw] sm:shrink md:w-56 md:max-w-none md:shrink-0">
        <CompanySwitcher />
      </div>
      {/* History arrows are desktop chrome; phones go back with each screen's own back button */}
      <div className="hidden shrink-0 items-center md:flex">
        <button type="button" onClick={goBack} disabled={!canGoBack} title="Go back" aria-label="Go back" className="flex h-8 w-7 items-center justify-center rounded-md text-tm-rail-muted transition hover:bg-tm-rail-tint/10 hover:text-tm-on-rail disabled:cursor-not-allowed disabled:text-tm-on-rail/40 disabled:hover:bg-transparent">
          <Icon name="arrowLeft" size={18} />
        </button>
        <button type="button" onClick={goForward} disabled={!canGoForward} title="Go forward" aria-label="Go forward" className="flex h-8 w-7 items-center justify-center rounded-md text-tm-rail-muted transition hover:bg-tm-rail-tint/10 hover:text-tm-on-rail disabled:cursor-not-allowed disabled:text-tm-on-rail/40 disabled:hover:bg-transparent">
          <Icon name="arrowRight" size={18} />
        </button>
      </div>
      <button
        type="button"
        onClick={onToggleSidebar}
        title={sidebarOpen ? "Hide conversations sidebar" : "Show conversations sidebar"}
        aria-label={sidebarOpen ? "Hide conversations sidebar" : "Show conversations sidebar"}
        aria-expanded={sidebarOpen}
        aria-controls="conversation-sidebar"
        className="relative z-10 hidden h-8 w-8 shrink-0 items-center justify-center rounded-md text-tm-rail-muted transition hover:bg-tm-rail-tint/10 hover:text-tm-on-rail md:flex"
      >
        <Icon name="panelLeft" size={18} className={sidebarOpen ? "" : "rotate-180"} />
      </button>
      {/* The input drops its own outline (it would sit inside the pill), so the pill carries the keyboard focus ring:
          cyan, which shows against the navy bar where the usual focus blue barely did */}
      <form
        className="mx-auto flex min-w-0 w-full max-w-xl items-center gap-2 rounded-lg border border-tm-rail-tint/15 bg-tm-rail-tint/10 px-2.5 py-1 text-tm-on-rail transition focus-within:bg-tm-card focus-within:text-zinc-900 has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-tm-rail-accent"
        onSubmit={(e) => {
          e.preventDefault();
          if (q.trim()) setView("search", q.trim());
        }}
      >
        <Icon name="search" size={16} className="opacity-60" />
        <input
          value={q}
          onChange={(e) => setDraft({ query, text: e.target.value })}
          id="message-search"
          placeholder="Search messages  ·  from:@name  in:#channel  has:link"
          aria-label="Search messages"
          aria-keyshortcuts="Control+G Meta+G"
          className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-current placeholder:opacity-80"
        />
        {/* The chip names this box's own shortcut. It used to say "Ctrl K" and open the conversation switcher, which
            isn't search; the switcher keeps Ctrl/Cmd+K and its own button */}
        <kbd aria-hidden className="hidden rounded-md border md:block border-current/20 px-1.5 py-0.5 font-mono text-[11px] opacity-60">
          {MOD_KEY} G
        </kbd>
      </form>
      <button
        type="button"
        onClick={onSwitcher}
        title={`Jump to a conversation (${MOD_KEY} K)`}
        aria-label="Jump to a conversation"
        aria-keyshortcuts="Control+K Meta+K"
        className="hidden h-8 w-8 shrink-0 items-center justify-center rounded-md text-tm-rail-muted transition hover:bg-tm-rail-tint/10 hover:text-tm-on-rail md:flex"
      >
        <Icon name="messages" size={18} />
      </button>
      {!desktopTitlebar && <ProfileMenu placement="header" />}
      {windowControls && (
        // Keeps the header's right edge clear; the buttons themselves sit on the window's top edge, like Windows' own.
        // Each is called with no arguments: these are contextBridge functions, and passing React's click event to one
        // throws (the event can't be cloned across the bridge), so the buttons did nothing.
        <div aria-hidden className="w-[102px] shrink-0 self-stretch" />
      )}
      {windowControls && (
        <div className="tm-desktop-window-controls fixed right-0 top-0 z-50 flex h-7 items-stretch">
          <button type="button" onClick={() => windowControls.minimize()} title="Minimize" aria-label="Minimize window" className="flex w-[34px] items-center justify-center text-tm-rail-muted transition hover:bg-tm-rail-tint/10 hover:text-tm-on-rail">
            <Icon name="windowMinimize" size={11} />
          </button>
          <button
            type="button"
            onClick={() => windowControls.toggleMaximize()}
            title={maximized ? "Restore" : "Maximize"}
            aria-label={maximized ? "Restore window" : "Maximize window"}
            className="flex w-[34px] items-center justify-center text-tm-rail-muted transition hover:bg-tm-rail-tint/10 hover:text-tm-on-rail"
          >
            <Icon name={maximized ? "windowRestore" : "windowMaximize"} size={11} />
          </button>
          <button type="button" onClick={() => windowControls.close()} title="Close" aria-label="Close window" className="flex w-[34px] items-center justify-center text-tm-rail-muted transition hover:bg-red-600 hover:text-white">
            <Icon name="x" size={13} />
          </button>
        </div>
      )}
    </header>
  );
}

function ProfileMenu({ placement }: { placement: "header" | "rail" }) {
  const { me } = useChat();
  const [menu, setMenu] = useState(false);
  const [statusModal, setStatusModal] = useState(false);
  const [profileModal, setProfileModal] = useState(false);
  const [support, setSupport] = useState(false);
  useExpiry(me);
  const status = activeStatus(me);
  const dnd = inDnd(me);
  const menuRef = useRef<HTMLDivElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!menu) return;
    const close = (e: MouseEvent) => {
      const target = e.target as Node;
      if (!menuRef.current?.contains(target) && !popupRef.current?.contains(target)) setMenu(false);
    };
    // Captured, ahead of the conversation's own Esc (mark read, which also clears the "New" line) and the message
    // box's, which ran first and kept the key: the menu stayed open. Focus goes back to the avatar button.
    const esc = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      setMenu(false);
      buttonRef.current?.focus();
    };
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", esc, true);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", esc, true);
    };
  }, [menu]);

  const setDnd = async (hours: number | null) => {
    await pauseNotifications(me.id, hours);
    setMenu(false);
  };
  const menuPosition = placement === "rail" ? "fixed bottom-1 left-[4.5rem]" : "absolute top-11 right-0";
  const menuContent = (
    <div ref={popupRef} className={`tm-pop tm-float ${menuPosition} z-50 w-64 rounded-2xl bg-tm-card p-2 text-sm`}>
      <div className="flex items-center gap-3 px-2 py-2">
        <Avatar profile={me} size={40} online />
        <div className="min-w-0">
          <div className="truncate font-semibold">{displayName(me)}</div>
          <div className="truncate text-xs text-zinc-500">{status ? `${status.emoji} ${status.text}` : `@${me.username}`}</div>
        </div>
      </div>
      <MenuItem icon="user" onClick={() => { setProfileModal(true); setMenu(false); }}>Edit profile</MenuItem>
      <MenuItem icon="smile" onClick={() => { setStatusModal(true); setMenu(false); }}>{status ? "Edit status" : "Set a status"}</MenuItem>
      <ThemeChoice />
      <div className="my-1 h-px bg-tm-line" />
      {dnd ? (
        <>
          <div className="px-3 pt-1 pb-0.5 text-xs text-zinc-400">{dndTitle(me)}</div>
          <MenuItem icon="bell" onClick={() => setDnd(null)}>Resume notifications</MenuItem>
        </>
      ) : (
        <>
          <div className="px-3 pt-1 pb-0.5 text-xs text-zinc-400">Pause notifications</div>
          {[[0.5, "30 minutes"], [1, "1 hour"], [8, "8 hours"], [24, "24 hours"]].map(([h, label]) => (
            <MenuItem key={h} icon="moon" onClick={() => setDnd(h as number)}>{label}</MenuItem>
          ))}
        </>
      )}
      <div className="my-1 h-px bg-tm-line" />
      <MenuItem icon="messages" onClick={() => { setSupport(true); setMenu(false); }}>Contact support</MenuItem>
      <MenuItem onClick={signOut}>Sign out</MenuItem>
    </div>
  );

  return (
    <>
      <div className={`relative ${placement === "rail" ? "hidden md:block" : ""}`} ref={menuRef}>
        <button
          ref={buttonRef}
          onClick={() => setMenu(!menu)}
          aria-label="Your profile and preferences"
          aria-haspopup="true"
          aria-expanded={menu}
          title="Profile and preferences"
          className={placement === "rail" ? "flex h-9 w-9 items-center justify-center rounded-xl transition hover:bg-tm-rail-tint/10" : "tm-hit flex items-center gap-2 rounded-xl px-2 py-1 transition hover:bg-tm-rail-tint/10"}
        >
          {placement === "header" && status && <span title={status.text}>{status.emoji || <Icon name="messages" size={16} className="text-tm-rail-muted" />}</span>}
          {placement === "header" && dnd && (
            <span title={dndTitle(me)}>
              <Icon name="moon" size={16} className="text-tm-rail-muted" />
            </span>
          )}
          <Avatar profile={me} size={30} online />
        </button>
        {menu && (placement === "rail" ? typeof document !== "undefined" && createPortal(menuContent, document.body) : menuContent)}
      </div>
      {statusModal && <StatusModal onClose={() => setStatusModal(false)} />}
      {profileModal && <ProfileModal onClose={() => setProfileModal(false)} />}
      {support && <SupportModal onClose={() => setSupport(false)} />}
    </>
  );
}

// Desktop app too old to update itself (see DESKTOP_AUTO_UPDATE_SINCE): ask for a one-time install. Hidden for the session once dismissed.
function DesktopUpdateBar() {
  // Chat only renders in the browser (it reads window at render), so this is worked out once, up front
  const [show, setShow] = useState(() => {
    const v = /WorkchimeDesktop\/(\d+)\.(\d+)\.(\d+)/.exec(navigator.userAgent)?.slice(1).map(Number);
    if (!v) return false;
    const i = v.findIndex((n, k) => n !== DESKTOP_AUTO_UPDATE_SINCE[k]);
    let dismissed = false;
    try {
      dismissed = sessionStorage.getItem("desktop-update-dismissed") === "1";
    } catch {}
    return i >= 0 && v[i] < DESKTOP_AUTO_UPDATE_SINCE[i] && !dismissed;
  });
  const mac = /Mac/i.test(navigator.platform || navigator.userAgent);

  if (!show) return null;
  const dismiss = () => {
    try {
      sessionStorage.setItem("desktop-update-dismissed", "1");
    } catch {}
    setShow(false);
  };
  return (
    <div className="flex items-center gap-3 bg-amber-50 px-4 py-2 text-sm text-amber-900">
      <Icon name="download" size={16} className="shrink-0" />
      <span className="flex-1">A new version of the desktop app is ready. Install it once, and future updates arrive on their own.</span>
      <a href={`${DESKTOP_RELEASE}/${mac ? "Workchime.dmg" : "Workchime-Setup.exe"}`} target="_blank" rel="noreferrer" className="rounded-lg bg-tm-ink px-3 py-1 font-medium text-tm-card hover:opacity-90">
        Download update
      </a>
      <button onClick={dismiss} className="rounded-lg p-1 hover:bg-amber-100" aria-label="Dismiss">
        <Icon name="x" size={14} />
      </button>
    </div>
  );
}

const pauseNotifications = (uid: string, hours: number | null) =>
  supabase.from("profiles").update({ dnd_until: hours ? new Date(Date.now() + hours * 3600_000).toISOString() : null }).eq("id", uid);

const MenuItem = ({ onClick, icon, children }: { onClick: () => void; icon?: IconName; children: React.ReactNode }) => (
  <button onClick={onClick} className="flex w-full items-center gap-2 rounded-lg px-3 py-1.5 text-left transition hover:bg-tm-blue-light hover:text-tm-blue-dark">
    {icon && <Icon name={icon} size={15} className="opacity-70" />}
    {children}
  </button>
);

// Light / Dark / System in the profile menu, remembered on this device (lib/theme.ts). The rail's sun/moon only
// flips between light and dark, so this is the way back to following the system, which then tracks it live.
const THEMES: [ThemePref, string][] = [
  ["light", "Light"],
  ["dark", "Dark"],
  ["system", "System"],
];
function ThemeChoice() {
  const pref = useThemePref();
  return (
    <div className="flex items-center gap-2 px-3 py-1.5">
      <span className="flex-1">Theme</span>
      <div role="radiogroup" aria-label="Theme" className="flex rounded-lg bg-tm-surface p-0.5 text-xs">
        {THEMES.map(([id, label]) => (
          <button
            key={id}
            role="radio"
            aria-checked={pref === id}
            onClick={() => setThemePref(id)}
            className={`rounded-md px-2 py-1 transition ${pref === id ? "bg-tm-card font-semibold text-tm-blue-dark shadow-sm" : "text-zinc-500 hover:text-zinc-800"}`}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  );
}

// Sun / moon at the foot of the rail: flips between light and dark, remembered on this device (lib/theme.ts).
// Until it's pressed the app follows the system setting; Profile menu > Theme > System goes back to that.
function ThemeToggle() {
  const dark = useResolvedTheme() === "dark";
  const label = dark ? "Switch to light mode" : "Switch to dark mode";
  return (
    <button
      onClick={() => setThemePref(dark ? "light" : "dark")}
      title={label}
      aria-label={label}
      className="hidden h-9 w-9 shrink-0 items-center justify-center rounded-xl text-tm-rail-muted transition hover:bg-tm-rail-tint/10 hover:text-tm-on-rail md:mt-auto md:mb-2 md:flex"
    >
      <Icon name={dark ? "sun" : "moon"} size={20} />
    </button>
  );
}

type Tab = ChatTab;

const railRing = { boxShadow: "0 0 0 2px var(--tm-rail)" };
const SIDEBAR_MIN_WIDTH = 220;
// The shortcut modifier as the keyboard labels it
const MOD_KEY = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform) ? "⌘" : "Ctrl";
const SIDEBAR_DEFAULT_WIDTH = 256;
const SIDEBAR_MAX_WIDTH = 480;
const MAIN_MIN_WIDTH = 360;
const RAIL_WIDTH = 64;

function SidebarResizeHandle({
  width,
  minWidth,
  maxWidth,
  resizing,
  onResize,
  onCommit,
  onInteractionChange,
}: {
  width: number;
  minWidth: number;
  maxWidth: number;
  resizing: boolean;
  onResize: (width: number) => void;
  onCommit: (width: number) => void;
  onInteractionChange: (active: boolean) => void;
}) {
  const drag = useRef<{ pointerId: number; x: number; width: number; currentWidth: number } | null>(null);
  const clamp = (value: number) => Math.min(maxWidth, Math.max(minWidth, value));

  const stopDrag = (pointerId: number, x?: number) => {
    const active = drag.current;
    if (!active || active.pointerId !== pointerId) return;
    const finalWidth = x === undefined ? active.currentWidth : clamp(active.width + x - active.x);
    drag.current = null;
    onResize(finalWidth);
    onCommit(finalWidth);
    onInteractionChange(false);
  };

  return (
    <div
      role="separator"
      aria-label="Resize conversations sidebar"
      aria-orientation="vertical"
      aria-valuemin={minWidth}
      aria-valuemax={maxWidth}
      aria-valuenow={width}
      tabIndex={0}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        drag.current = { pointerId: event.pointerId, x: event.clientX, width, currentWidth: width };
        event.currentTarget.setPointerCapture(event.pointerId);
        onInteractionChange(true);
      }}
      onPointerMove={(event) => {
        const active = drag.current;
        if (active?.pointerId === event.pointerId) {
          active.currentWidth = clamp(active.width + event.clientX - active.x);
          onResize(active.currentWidth);
        }
      }}
      onPointerUp={(event) => stopDrag(event.pointerId, event.clientX)}
      onPointerCancel={(event) => stopDrag(event.pointerId, event.clientX)}
      onLostPointerCapture={(event) => stopDrag(event.pointerId)}
      onKeyDown={(event) => {
        let nextWidth: number | null = null;
        const step = event.shiftKey ? 40 : 16;
        if (event.key === "ArrowLeft") nextWidth = clamp(width - step);
        if (event.key === "ArrowRight") nextWidth = clamp(width + step);
        if (event.key === "Home") nextWidth = minWidth;
        if (event.key === "End") nextWidth = maxWidth;
        if (nextWidth === null) return;
        event.preventDefault();
        onResize(nextWidth);
        onCommit(nextWidth);
      }}
      className={`absolute inset-y-0 -left-1 z-20 w-2 cursor-col-resize touch-none select-none border-r-2 border-transparent transition-colors ${
        resizing ? "" : "hover:border-tm-cyan focus-visible:border-tm-cyan"
      }`}
    />
  );
}

// Slack-style app rail: switches what the sidebar lists
function Rail({ tab, onTab, onConsole, className, tracked }: { tab: Tab; onTab: (t: Tab, clearView?: boolean) => void; onConsole: () => void; className: string; tracked: boolean }) {
  const { me, superAdmin, plan, channels, memberships, previews, unread, threadUnread, view, setView, notifications } = useChat();
  // Views opened from the rail; while one shows, the tab buttons aren't highlighted
  const railView = view === "tasks" || view === "saved" || view === "reminders" || view === "admin" || view === "tracking" || view === "platform";
  // Home always closes whatever view fills the main pane (Members, Projects, Search, …) and goes back to the
  // conversation; before, it only did that for the views opened from the rail, so from anywhere else it looked dead
  const tabTo = (t: Tab) => onTab(t, railView || (t === "home" && !!view));
  let dmUnread = 0;
  let homeUnread = false;
  let mentions = 0;
  for (const [id, u] of Object.entries(unread)) {
    if (!memberships[id] || memberships[id].muted || channels[id]?.archived) continue;
    // A closed DM's messages from before it was closed don't count: it isn't listed anywhere to clear them from
    // (a newer message reopens it, and then it counts again)
    if (channels[id]?.kind === "dm") dmUnread += dmClosed(memberships[id], previews[id]) ? 0 : u.unread;
    else {
      homeUnread ||= u.unread > 0;
      mentions += u.mentions;
    }
  }
  mentions += Object.values(threadUnread).reduce((n, t) => n + (memberships[t.channelId]?.muted ? 0 : t.mentions), 0);
  mentions += notifications.filter((n) => !n.read_at).length;

  // Desktop app taskbar/dock badge, like Slack: DMs and mentions as a number, a dot for other unread channels.
  // The rail stays mounted (hidden by CSS on phones), so this tracks every change; it clears on sign-out or company loss.
  const badgeCount = dmUnread + mentions;
  useEffect(() => window.workchime?.badge?.(badgeCount, homeUnread), [badgeCount, homeUnread]);
  useEffect(() => () => window.workchime?.badge?.(0, false), []);

  return (
    <>
      {/* Bottom tab bar on phones, left rail from md up */}
      <nav
        aria-label="Main"
        className={`${className} tm-rail-nav relative z-10 shrink-0 justify-around gap-0.5 overflow-hidden bg-tm-rail px-0.5 md:overflow-x-hidden md:overflow-y-auto md:px-0 border-t border-tm-rail-tint/15 md:border-t-0 md:border-r pt-1.5 pb-[max(0.375rem,env(safe-area-inset-bottom))] md:w-16 md:flex-col md:items-center md:justify-start md:gap-1 md:pt-3 md:pb-1`}
      >
        <RailButton active={!railView && tab === "home"} onClick={() => tabTo("home")} icon="home" label="Home" dot={homeUnread} />
        <RailButton active={!railView && tab === "dms"} onClick={() => tabTo("dms")} icon="dms" label="DMs" count={dmUnread} />
        <RailButton active={!railView && tab === "activity"} onClick={() => tabTo("activity")} icon="bell" label="Activity" count={mentions} />
        <RailButton active={view === "tasks"} onClick={() => setView("tasks")} icon="checkSquare" label="Tasks" />
        <RailButton active={view === "saved"} onClick={() => setView("saved")} icon="bookmark" label="Saved" />
        <RailButton active={view === "reminders"} onClick={() => setView("reminders")} icon="clock" label="Reminders" />
        {((isAdmin(me) && plan?.employee_tracking) || tracked) && <RailButton active={view === "tracking"} onClick={() => setView("tracking")} icon="eye" label="Tracker" />}
        {isAdmin(me) && <RailButton active={view === "admin"} onClick={() => setView("admin")} icon="wrench" label="Admin" />}
        {/* Always in reach on desktop, whichever list the sidebar shows; phones have it in the Home list */}
        {superAdmin && (
          <span className="hidden md:contents">
            <RailButton active={view === "platform"} onClick={onConsole} icon="shield" label="Super admin" />
          </span>
        )}
        <ThemeToggle />
        {window.workchime?.windowControls && <ProfileMenu placement="rail" />}
      </nav>
    </>
  );
}

const RailButton = ({ active, onClick, icon, label, count, dot }: { active: boolean; onClick: () => void; icon: IconName; label: string; count?: number; dot?: boolean }) => (
  <button onClick={onClick} title={label} aria-current={active ? "page" : undefined} className="group flex min-w-0 flex-1 flex-col items-center gap-1 rounded-xl text-[10px] font-semibold min-[400px]:text-[11px] md:min-h-[52px] md:flex-none">
    <span
      className={`relative flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition min-[400px]:h-10 min-[400px]:w-10 md:h-9 md:w-9 ${
        active ? "bg-tm-rail-tint/20 text-tm-on-rail" : "text-tm-rail-muted group-hover:bg-tm-rail-tint/10 group-hover:text-tm-on-rail"
      }`}
    >
      <Icon name={icon} size={20} />
      {!!count && (
        <span className="tm-pop absolute -top-1 -right-1.5 min-w-[18px] rounded-full bg-red-600 px-1 text-center text-[10px] leading-[18px] font-bold text-white" style={railRing}>
          {count > 99 ? "99+" : count}
        </span>
      )}
      {/* Read out with the label, as the count is; the bare dot said nothing to a screen reader */}
      {!count && dot && (
        <span className="absolute top-0.5 right-0.5 h-2 w-2 rounded-full bg-tm-on-rail" style={railRing}>
          <span className="sr-only">New messages</span>
        </span>
      )}
    </span>
    <span className={`max-w-full truncate text-center leading-3 md:max-w-14 md:overflow-visible md:text-[9px] md:whitespace-normal ${active ? "text-tm-on-rail" : "text-tm-rail-muted group-hover:text-tm-on-rail"}`}>{label}</span>
  </button>
);

const PanelHeader = ({ title, action }: { title: string; action?: React.ReactNode }) => (
  <div className="flex items-center px-2.5 pt-1.5 pb-3">
    <h2 className="flex-1 text-lg font-bold text-zinc-900">{title}</h2>
    {action}
  </div>
);

// Your own DM, pinned first in the DM lists. Before the first visit there is no channel yet: opening the row creates it.
function useSelfDm() {
  const { me, channels, memberships, dmMembers, reload, setActive } = useChat();
  const [busy, setBusy] = useState(false);
  const self = Object.values(channels).find((c) => memberships[c.id] && !c.archived && isSelfDm(c, dmMembers));
  const open = async () => {
    if (self) return setActive(self.id);
    if (busy) return;
    setBusy(true);
    const { data, error } = await supabase.rpc("get_or_create_dm", { p_user_ids: [me.id] });
    if (!error) await reload();
    setBusy(false);
    if (error) return console.error("Couldn't open your own DM", error);
    setActive(data);
  };
  return { self, open };
}

function DmList({ onNew }: { onNew: () => void }) {
  const { me, superAdmin, channels, memberships, previews, dmMembers, profiles, online, away, channelTitle, activeId, view, setActive, unread } = useChat();
  const closeDm = useCloseDm();
  const drafts = useDraftChannels(me.id);
  const { self, open: openSelf } = useSelfDm();
  const dms = Object.values(channels)
    .filter((c) => c.kind === "dm" && c.id !== self?.id && (memberships[c.id] || superAdmin) && !c.archived && (c.id === activeId || !dmClosed(memberships[c.id], previews[c.id])))
    .sort((a, b) => (previews[b.id]?.created_at ?? b.created_at).localeCompare(previews[a.id]?.created_at ?? a.created_at));

  return (
    <>
      <PanelHeader
        title="Direct messages"
        action={
          <button onClick={onNew} title="New message" aria-label="New message" className="rounded-lg p-1.5 text-zinc-500 transition hover:bg-tm-card hover:text-tm-on-rail">
            <Icon name="plus" size={18} />
          </button>
        }
      />
      <div className="space-y-0.5">
        {/* Not made until first opened: a stand-in row with the same look */}
        {!self && (
          <button onClick={openSelf} className="flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition hover:bg-tm-surface">
            <Avatar profile={profiles[me.id] ?? me} size={36} online={online.has(me.id)} away={away.has(me.id)} />
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[15px] leading-snug font-semibold text-zinc-700">{displayName(profiles[me.id] ?? me)} (you)</span>
              <span className="block truncate text-[13px] text-zinc-500">Notes, links and drafts, just for you</span>
            </span>
          </button>
        )}
        {(self ? [self, ...dms] : dms).map((c) => {
          const mine = c.id === self?.id;
          const others = (dmMembers[c.id] ?? []).filter((id) => id !== me.id);
          const p = profiles[others[0] ?? me.id];
          const pv = previews[c.id];
          const active = c.id === activeId && !view;
          const bold = !!unread[c.id]?.unread && !active && !memberships[c.id]?.muted;
          return (
            <div key={c.id} className="group relative">
              <button
                data-conversation={c.id}
                onClick={() => setActive(c.id)}
                aria-current={active ? "page" : undefined}
                className={`flex w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition ${mine ? "" : "group-hover:pr-9 group-has-[:focus-visible]:pr-9"} ${active ? "bg-tm-card shadow-[inset_3px_0_0_var(--tm-cyan)]" : "hover:bg-tm-surface"}`}
              >
                {others.length > 1 ? (
                  <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-tm-blue-light text-sm font-bold text-tm-blue">{others.length}</span>
                ) : (
                  <Avatar profile={p} size={36} online={online.has(p?.id)} away={away.has(p?.id)} />
                )}
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline gap-2">
                    {/* Up to two lines: cut to one, "QA Tester One" and "QA Tester Two" looked the same */}
                    <span title={channelTitle(c)} className={`line-clamp-2 flex-1 break-words text-[15px] leading-snug ${bold ? "font-bold text-zinc-900" : "font-semibold text-zinc-700"}`}>{channelTitle(c)}</span>
                    {pv && <span className="shrink-0 text-[11px] text-zinc-400">{dayLabel(pv.created_at) === "Today" ? timeOf(pv.created_at) : dayLabel(pv.created_at)}</span>}
                  </span>
                  <span className={`block truncate text-[13px] ${bold ? "text-zinc-800" : "text-zinc-500"}`}>
                    {!active && drafts.has(c.id) ? (
                      <>
                        <span className="font-semibold">Draft:</span> {plainText(readDraft(draftKey(me.id, c.id)))}
                      </>
                    ) : pv ? (
                      `${pv.bot_name ? `${pv.bot_name}: ` : pv.user_id === me.id && !mine ? "You: " : ""}${pv.body || "Attachment"}`
                    ) : mine ? (
                      "Notes, links and drafts, just for you"
                    ) : !memberships[c.id] ? (
                      // Previews only cover your own conversations
                      "Viewing as super admin"
                    ) : (
                      "No messages yet"
                    )}
                  </span>
                </span>
                {bold && (
                  <span className={mine ? "contents" : "contents group-hover:hidden group-has-[:focus-visible]:hidden"}>
                    <Badge count={unread[c.id].unread} strong />
                  </span>
                )}
              </button>
              {!mine && memberships[c.id] && (
                <button
                  onClick={() => closeDm(c.id)}
                  title="Close conversation"
                  aria-label={`Close conversation with ${channelTitle(c)}`}
                  className="absolute top-1/2 right-2 -translate-y-1/2 rounded-md p-1 invisible text-zinc-400 transition group-hover:visible group-has-[:focus-visible]:visible hover:bg-tm-card hover:text-tm-on-rail"
                >
                  <Icon name="x" size={14} />
                </button>
              )}
            </div>
          );
        })}
      </div>
    </>
  );
}

// Mentions of me (direct, @everyone, @here) across conversations I'm in, plus task assignments
function ActivityList() {
  const { me, profiles, channels, memberships, channelTitle, unread, threadUnread, setActive, setThread, notifications, markNotificationsRead, openTask, openReports } = useChat();
  const [items, setItems] = useState<Message[] | null>(null);
  // Refetch when a new mention arrives
  const mentionKey = Object.values(unread).reduce((n, u) => n + u.mentions, 0) + Object.values(threadUnread).reduce((n, t) => n + t.mentions, 0);

  useEffect(() => {
    supabase
      .from("messages")
      // Only this company's conversations, filtered in the database like Search: the 50 newest across every company
      // were fetched before, so a busy second company could leave this list short or empty
      .select("*, channels!inner(company_id)")
      .eq("channels.company_id", me.current_company_id ?? "00000000-0000-0000-0000-000000000000")
      .is("deleted_at", null)
      .neq("user_id", me.id)
      // Same test as notifications (`(^|\s)@(everyone|channel|here)\M`), so "me@everyone.io" or "@everyones" isn't a mention (@channel is the old name of @everyone)
      .or(`mentions.cs.{${me.id}},body.imatch."(^|[[:space:]])@(everyone|channel|here)([^[:alnum:]_]|$)"`)
      .order("created_at", { ascending: false })
      .limit(50)
      .then(({ data }) => setItems((data as Message[]) ?? []));
  }, [me.id, me.current_company_id, mentionKey]);

  // @everyone/@here only mean something in channels; the picker doesn't offer them in DMs
  const shown = items?.filter((m) => memberships[m.channel_id] && (m.mentions.includes(me.id) || (channels[m.channel_id]?.kind !== "dm" && mentionsMe(m, me.id))));
  const open = (m: Message) => {
    setActive(m.channel_id, m.parent_id && !m.also_in_channel ? null : m.id);
    if (m.parent_id) setThread({ id: m.parent_id, channelId: m.channel_id });
  };
  // Mentions and notifications in one timeline, newest first
  const feed = shown
    ? [...shown.map((m) => ({ at: m.created_at, m, n: null })), ...notifications.map((n) => ({ at: n.created_at, m: null, n }))].sort((a, b) => b.at.localeCompare(a.at))
    : null;
  const unreadCount = notifications.filter((n) => !n.read_at).length;
  const ago = (iso: string) => (dayLabel(iso) === "Today" ? timeOf(iso) : dayLabel(iso));

  return (
    <>
      <PanelHeader
        title="Activity"
        action={
          unreadCount > 0 && (
            <button onClick={() => markNotificationsRead()} className="rounded-lg px-2 py-1 text-xs font-medium text-tm-blue transition hover:bg-tm-surface">
              Mark all read
            </button>
          )
        }
      />
      {!feed && <RowSkeleton />}
      {feed?.length === 0 && <p className="px-2.5 text-sm text-zinc-400">Nothing yet. Mentions and task updates show up here.</p>}
      <div className="space-y-1">
        {feed?.map(({ m, n }) => {
          if (n) {
            const isNew = !n.read_at;
            return (
              <button
                key={n.id}
                onClick={() => {
                  markNotificationsRead([n.id]);
                  if (n.task_id) openTask(n.task_id);
                  else if (n.kind === "project_report") openReports(n.data?.from && n.data.to ? { from: n.data.from, to: n.data.to } : undefined);
                }}
                className={`tm-fade-up flex w-full gap-2.5 rounded-xl px-2.5 py-2 text-left transition hover:bg-tm-surface ${isNew ? "bg-tm-blue-light" : ""}`}
              >
                <span className="relative">
                  {/* No actor (a system notification): the app mark, not a "?" avatar */}
                  {n.actor_id ? <Avatar profile={profiles[n.actor_id]} size={32} /> : <Mark size={32} className="rounded-[30%]" />}
                  <span className="absolute -right-1 -bottom-1 flex h-4 w-4 items-center justify-center rounded-md bg-tm-blue text-tm-on-blue ring-2 ring-tm-ring">
                    <Icon name={n.kind === "project_report" ? "list" : "checkSquare"} size={10} />
                  </span>
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex items-baseline gap-2 text-xs text-zinc-400">
                    <span className="flex-1 truncate">{NOTIFICATION_LABEL[n.kind]}</span>
                    <span className="shrink-0" title={fullDate(n.created_at)}>{ago(n.created_at)}</span>
                  </span>
                  <span className={`block truncate text-sm text-zinc-800 ${isNew ? "font-bold" : "font-semibold"}`}>{n.title}</span>
                  <span className="line-clamp-2 text-[13px] text-zinc-600">{n.body}</span>
                </span>
                {/* aria-label on a plain span isn't read out; the text is */}
                {isNew && (
                  <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-tm-blue">
                    <span className="sr-only">Unread</span>
                  </span>
                )}
              </button>
            );
          }
          if (!m) return null;
          const ch = channels[m.channel_id];
          return (
            <button key={m.id} onClick={() => open(m)} className="tm-fade-up flex w-full gap-2.5 rounded-xl px-2.5 py-2 text-left transition hover:bg-tm-surface">
              {/* A bot's message carries the id of the person it was posted for: show the app mark, as the toasts do */}
              {m.bot_name ? <Mark size={32} className="rounded-[30%]" /> : <Avatar profile={profiles[m.user_id]} size={32} />}
              <span className="min-w-0 flex-1">
                {/* The source gets the whole width; the time sits with the name, so "Mention in #qa-…" isn't cut short */}
                <span className="block truncate text-xs text-zinc-400" title={ch && ch.kind !== "dm" ? `#${ch.name}` : undefined}>
                  {m.parent_id ? "Thread in " : "Mention in "}
                  {ch ? (ch.kind === "dm" ? channelTitle(ch) : `#${ch.name}`) : "channel"}
                </span>
                <span className="flex items-baseline gap-2">
                  <span className="min-w-0 flex-1 truncate text-sm font-semibold text-zinc-800">{m.bot_name ?? displayName(profiles[m.user_id])}</span>
                  <span className="shrink-0 text-xs text-zinc-400" title={fullDate(m.created_at)}>{ago(m.created_at)}</span>
                </span>
                {/* Plain text, as in the toasts and sidebar previews, with @usernames shown as names */}
                <span className="line-clamp-2 text-[13px] text-zinc-600">{withMentionNames(plainText(m.body), profiles) || "Attachment"}</span>
              </span>
            </button>
          );
        })}
      </div>
    </>
  );
}

function Sidebar({ tab, onConsole, className, collapsed, width, resizing }: { tab: Tab; onConsole: () => void; className: string; collapsed: boolean; width: number; resizing: boolean }) {
  const { me, company, superAdmin, channels, memberships, online, away, channelTitle, dmMembers, profiles, previews, view, setView, threadUnread, meetings, unread, activeId, projects } = useChat();
  const closeDm = useCloseDm();
  const now = useNow(30_000);
  const liveMeetings = meetings.some((m) => meetingLive(m, now) && m.meeting_invitees.some((i) => i.user_id === me.id && i.response !== "declined"));
  const newThreads = Object.values(threadUnread).filter((t) => !memberships[t.channelId]?.muted);
  const threadMentions = newThreads.reduce((n, t) => n + t.mentions, 0);
  const [modal, setModal] = useState<"create" | "browse" | "dm" | null>(null);
  // The banner shows while the browser hasn't been asked yet. Dismissing it (or the browser's own prompt, which
  // leaves the permission at "default") is remembered on this device, so it doesn't come back after every sign-in.
  const [notifPerm, setNotifPerm] = useState<string>(() =>
    !("Notification" in window) ? "denied" : Notification.permission === "default" && localStorage.getItem("tm-notif-dismissed") ? "dismissed" : Notification.permission,
  );
  const dismissNotif = () => {
    localStorage.setItem("tm-notif-dismissed", "1");
    setNotifPerm("dismissed");
  };

  // Closed DMs stay out until something new arrives in them (or while one is open).
  // Super admins see every conversation of the company they opened, including those they are not a member of.
  const list = Object.values(channels).filter(
    (c) => (memberships[c.id] || superAdmin) && !c.archived && !(c.kind === "dm" && c.id !== activeId && !isSelfDm(c, dmMembers) && dmClosed(memberships[c.id], previews[c.id])),
  );
  const starred = list.filter((c) => memberships[c.id]?.starred);
  const rooms = list.filter((c) => c.kind !== "dm" && !memberships[c.id]?.starred).sort((a, b) => (a.name ?? "").localeCompare(b.name ?? ""));
  // Your own DM is pinned first (unless starred, then it's under Starred like any other)
  const { self, open: openSelf } = useSelfDm();
  const dms = list
    .filter((c) => c.kind === "dm" && c.id !== self?.id && !memberships[c.id]?.starred)
    .sort((a, b) => (previews[b.id]?.created_at ?? b.created_at).localeCompare(previews[a.id]?.created_at ?? a.created_at));
  if (self && !memberships[self.id].starred) dms.unshift(self);
  // What a collapsed section still lists, as in Slack: the open conversation and the ones with something new
  // (unread messages or followed-thread replies unless muted, mentions always: the same as the badges below)
  const stillShown = (c: Channel) => {
    const u = unread[c.id];
    const muted = memberships[c.id]?.muted;
    return (c.id === activeId && !view) || !!u?.mentions || (!muted && (!!u?.unread || Object.values(threadUnread).some((t) => t.channelId === c.id)));
  };

  const renderItem = (c: Channel) => {
    if (c.kind !== "dm") return <Item key={c.id} id={c.id} label={c.name ?? ""} icon={<ChannelIcon kind={c.kind} size={15} />} />;
    const others = (dmMembers[c.id] ?? []).filter((id) => id !== me.id);
    const p = profiles[others[0] ?? me.id];
    return (
      <Item
        key={c.id}
        id={c.id}
        label={channelTitle(c)}
        onClose={c.id === self?.id || !memberships[c.id] ? undefined : () => closeDm(c.id)}
        status={others.length === 1 ? p : undefined}
        icon={
          others.length > 1 ? (
            <span className="flex h-[18px] w-[18px] items-center justify-center rounded-md bg-tm-blue-light text-[10px] font-bold text-tm-blue">{others.length}</span>
          ) : (
            <Avatar profile={p} size={18} online={online.has(p?.id)} away={away.has(p?.id)} />
          )
        }
      />
    );
  };

  return (
    <aside
      id="conversation-sidebar"
      aria-label="Conversations"
      aria-hidden={collapsed}
      inert={collapsed}
      style={{ "--sidebar-width": `${width}px` } as React.CSSProperties}
      className={`${className} tm-sidebar w-full shrink-0 flex-col overflow-hidden px-2 pt-3 md:border-r md:border-tm-rail-tint/10 md:p-2 ${
        resizing ? "transition-none" : "transition-[width,flex-basis] duration-200 ease-in-out"
      } ${collapsed ? "md:w-0 md:basis-0 md:border-0 md:p-0" : "md:w-[var(--sidebar-width)] md:basis-[var(--sidebar-width)]"}`}
    >
      {tab === "dms" ? (
        <nav className="flex-1 overflow-y-auto pr-1 pb-4">
          <DmList onNew={() => setModal("dm")} />
        </nav>
      ) : tab === "activity" ? (
        <nav className="flex-1 overflow-y-auto pr-1 pb-4">
          <ActivityList />
        </nav>
      ) : (
        <nav className="flex-1 overflow-y-auto pr-1 pb-4">
          <div className="space-y-0.5">
            <NavButton
              active={view === "threads"}
              onClick={() => setView("threads")}
              icon="messages"
              label="Threads"
              badge={newThreads.length ? <Badge count={threadMentions || newThreads.length} strong={threadMentions > 0} /> : undefined}
            />
            <NavButton
              active={view === "meetings"}
              onClick={() => setView("meetings")}
              icon="calendar"
              label="Meetings"
              badge={liveMeetings ? <span className="rounded-full bg-tm-green px-1.5 py-px text-[11px] font-bold text-white">Live</span> : undefined}
            />
            <NavButton active={view === "members"} onClick={() => setView("members")} icon="users" label="Members" />
            {canSeeReports(me, projects) && <NavButton active={view === "reports"} onClick={() => setView("reports")} icon="list" label="Reports" />}
            {superAdmin && <NavButton active={view === "platform"} onClick={onConsole} icon="shield" label="Super admin" />}
          </div>
          {notifPerm === "default" && (
            <div className="relative mt-3 rounded-xl border border-tm-line bg-tm-card text-xs text-zinc-600">
              <button
                onClick={() =>
                  Notification.requestPermission().then((p) => {
                    if (p === "default") return dismissNotif();
                    setNotifPerm(p);
                    enablePush();
                  })
                }
                className="flex w-full items-center gap-2 rounded-xl py-2 pl-3 pr-8 text-left transition hover:bg-tm-surface"
              >
                <Icon name="bell" size={14} />
                Enable notifications for DMs, mentions and calls, even when {APP_NAME} is closed
              </button>
              <button onClick={dismissNotif} title="Not now" aria-label="Dismiss" className="absolute right-1 top-1 rounded-lg p-1 text-zinc-400 transition hover:bg-tm-surface hover:text-zinc-700">
                <Icon name="x" size={12} />
              </button>
            </div>
          )}
          {starred.length > 0 && (
            <Section title="Starred" whenCollapsed={starred.filter(stillShown).map(renderItem)}>
              {starred.map(renderItem)}
            </Section>
          )}
          <SidebarProjects renderSection={(children, onAdd) => <Section title="Projects" onAdd={onAdd}>{children}</Section>} />
          <Section title="Channels" onAdd={can(me, company, "create_channels") ? () => setModal("create") : undefined} whenCollapsed={rooms.filter(stillShown).map(renderItem)}>
            {rooms.map(renderItem)}
            <button onClick={() => setModal("browse")} className="w-full rounded-lg px-2.5 py-1.5 text-left text-sm text-zinc-500 transition hover:bg-tm-surface hover:text-tm-on-rail">
              + Browse channels
            </button>
          </Section>
          <Section title="Direct messages" onAdd={() => setModal("dm")} whenCollapsed={dms.filter(stillShown).map(renderItem)}>
            {/* Not made until first opened: a stand-in row with the same look */}
            {!self && (
              <button onClick={openSelf} className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2.5 text-left text-[15px] text-zinc-600 transition hover:bg-tm-surface md:py-1.5">
                <span className="flex w-5 shrink-0 justify-center">
                  <Avatar profile={profiles[me.id] ?? me} size={18} online={online.has(me.id)} away={away.has(me.id)} />
                </span>
                <span className="truncate">{displayName(profiles[me.id] ?? me)} (you)</span>
              </button>
            )}
            {dms.map(renderItem)}
          </Section>
        </nav>
      )}
      {modal === "create" && <CreateChannel onClose={() => setModal(null)} />}
      {modal === "browse" && <BrowseChannels onClose={() => setModal(null)} />}
      {modal === "dm" && <NewDM onClose={() => setModal(null)} />}
    </aside>
  );
}

const NavButton = ({ active, onClick, icon, label, badge }: { active: boolean; onClick: () => void; icon: IconName; label: string; badge?: React.ReactNode }) => (
  <button
    onClick={onClick}
    aria-current={active ? "page" : undefined}
    className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2.5 text-left text-[15px] transition md:py-1.5 ${
      active ? "bg-tm-card font-semibold text-tm-on-rail shadow-[inset_3px_0_0_var(--tm-cyan)]" : badge ? "font-bold text-zinc-900 hover:bg-tm-surface" : "text-zinc-600 hover:bg-tm-surface"
    }`}
  >
    <span className="flex w-5 justify-center">
      <Icon name={icon} size={17} />
    </span>
    <span className="flex-1">{label}</span>
    {!active && badge}
  </button>
);

// Red for mentions/DMs, neutral for plain unread
const Badge = ({ count, strong }: { count: number; strong?: boolean }) => (
  <span className={`tm-pop min-w-5 rounded-full px-1.5 py-px text-center text-[11px] font-bold ${strong ? "bg-red-600 text-white" : "bg-zinc-200 text-zinc-700"}`}>
    {count > 99 ? "99+" : count}
  </span>
);

// `whenCollapsed`: what stays listed while the section is collapsed (the open conversation and unread ones), so
// collapsing a section never hides something new
function Section({ title, onAdd, children, whenCollapsed }: { title: string; onAdd?: () => void; children: React.ReactNode; whenCollapsed?: React.ReactNode[] }) {
  const [collapsed, setCollapsed] = useState(false);
  return (
    <div className="mt-5">
      <div className="flex items-center px-2.5 text-xs font-semibold tracking-wide text-zinc-400 uppercase">
        <button onClick={() => setCollapsed(!collapsed)} aria-expanded={!collapsed} className="flex flex-1 items-center gap-1.5 rounded transition hover:text-zinc-700">
          <span aria-hidden className={`text-[8px] transition-transform duration-200 ${collapsed ? "-rotate-90" : ""}`}>▼</span>
          {title}
        </button>
        {onAdd && (
          <button onClick={onAdd} className="rounded-md px-1.5 text-base leading-none transition hover:bg-tm-card hover:text-tm-on-rail" title={`Add to ${title.toLowerCase()}`} aria-label={`Add to ${title.toLowerCase()}`}>
            +
          </button>
        )}
      </div>
      {!collapsed ? (
        <div className="tm-fade mt-1.5 space-y-0.5">{children}</div>
      ) : (
        !!whenCollapsed?.length && <div className="mt-1.5 space-y-0.5">{whenCollapsed}</div>
      )}
    </div>
  );
}

function Item({ id, icon, label, status, onClose }: { id: string; icon: React.ReactNode; label: string; status?: Profile; onClose?: () => void }) {
  const { me, unread, threadUnread, activeId, view, memberships, setActive, huddles } = useChat();
  const drafts = useDraftChannels(me.id);
  const u = unread[id];
  const huddlers = huddles[id]?.length ?? 0;
  const active = id === activeId && !view;
  const muted = memberships[id]?.muted;
  const threadReplies = Object.values(threadUnread).some((t) => t.channelId === id);
  const bold = (!!u?.unread || threadReplies) && !active && !muted;
  // With a close button (DMs), it takes the place of the counts while the row is hovered or keyboard-focused
  const trailing = onClose ? "contents group-hover:hidden group-has-[:focus-visible]:hidden" : "contents";
  return (
    <div className="group relative">
      <button
        data-conversation={id}
        onClick={() => setActive(id)}
        aria-current={active ? "page" : undefined}
        className={`flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2.5 text-left transition md:py-1.5 ${
          active ? "bg-tm-card text-tm-on-rail shadow-[inset_3px_0_0_var(--tm-cyan)]" : "text-zinc-600 hover:bg-tm-surface"
        } ${muted && !active ? "opacity-50" : ""} ${onClose ? "group-hover:pr-8 group-has-[:focus-visible]:pr-8" : ""}`}
      >
        <span className="flex w-5 shrink-0 justify-center text-zinc-400">{icon}</span>
        <span className="min-w-0 flex-1">
          <span className={`flex items-center gap-1 text-[15px] ${bold ? "font-bold text-zinc-900" : active ? "font-semibold" : ""}`}>
            <span className="truncate">{label}</span>
            <InCallIcon userId={status?.id} />
            <StatusBadge profile={status} />
          </span>
        </span>
        <span className={trailing}>
          {/* Muted shows as an icon too, not only as a faded row */}
          {muted && (
            <span className="flex shrink-0 text-zinc-400" title="Muted">
              <Icon name="bell-off" size={13} />
              <span className="sr-only">Muted</span>
            </span>
          )}
          {huddlers > 0 && (
            <span className="flex shrink-0 items-center gap-0.5 text-[11px] font-semibold text-zinc-500" title={`${CALL} in progress · ${huddlers} ${huddlers === 1 ? "person" : "people"}`}>
              <Icon name="phone" size={13} />
              {huddlers}
            </span>
          )}
          {/* Unsent text waiting in this conversation's message box, as in Slack */}
          {!active && drafts.has(id) && !u?.unread && (
            <span className="flex shrink-0 text-zinc-400" title="Draft">
              <Icon name="pencil" size={13} />
              <span className="sr-only">Draft</span>
            </span>
          )}
          {!active && !muted && threadReplies && !u?.unread && (
            <span className="h-2 w-2 shrink-0 rounded-full bg-tm-on-rail" title="New replies in threads you follow">
              <span className="sr-only">New replies in threads you follow</span>
            </span>
          )}
          {!active && (u?.mentions ? <Badge count={u.mentions} strong /> : u?.unread && !muted ? <Badge count={u.unread} /> : null)}
        </span>
      </button>
      {onClose && (
        <button
          onClick={onClose}
          title="Close conversation"
          aria-label={`Close conversation with ${label}`}
          className="absolute top-1/2 right-1.5 -translate-y-1/2 rounded-md p-1 invisible text-zinc-400 transition group-hover:visible group-has-[:focus-visible]:visible hover:bg-tm-card hover:text-tm-on-rail"
        >
          <Icon name="x" size={13} />
        </button>
      )}
    </div>
  );
}
