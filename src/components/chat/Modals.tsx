"use client";

import { useEffect, useState } from "react";
import { supabase, displayName, friendlyError, can, isAdmin, type Channel, type Membership, type Message, type Webhook } from "@/lib/supabase";
import { timeOf, fileSize, plural } from "@/lib/format";
import { Avatar, askConfirm, askText, Modal, RowSkeleton, SidePanel, StatusBadge, Tabs, btn, btnGhost, input, showAlert } from "../ui";
import { InCallIcon } from "./InCall";
import { UpgradeNote } from "./Upgrade";
import { useChat, useCloseDm, type DetailsTab } from "./store";
import { usageChanged } from "./Plan";
import { isGeneral } from "./commands";
import { ChannelIcon, ForwardArrow, Icon, type IconName } from "../icons";
import { domainHref } from "@/lib/domains";

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9_\s-]/g, "");
// The database's limit too (normalize_channel_name), for creating and renaming alike
const NAME_MAX = 80;
const NAME_RULES = `Channel names use lowercase letters, numbers, hyphens and underscores, up to ${NAME_MAX} characters.`;
// A channel name as it is typed: what slug() leaves, cut to the limit. `dropped` says something was left out, so the
// field can say why instead of characters silently not appearing.
const typedName = (raw: string) => {
  const name = slug(raw).slice(0, NAME_MAX);
  return { name, dropped: name !== raw.toLowerCase() };
};
// Database errors about a channel's name, in words (channels_name_key: unique per company; channels_name_not_blank,
// "channel name is required": empty after trimming; "channel name is too long": over NAME_MAX)
const nameError = (msg: string) =>
  msg.includes("channels_name_key")
    ? "That name is already taken."
    : msg.includes("channels_name_not_blank") || msg.includes("channel name is required")
      ? "Give the channel a name."
      : msg.includes("channel name is too long")
        ? `Channel names can be at most ${NAME_MAX} characters.`
        : msg;
// The same limit /topic applies
const TOPIC_MAX = 250;

export function CreateChannel({ onClose }: { onClose: () => void }) {
  const { reload, setActive, plan } = useChat();
  const full = !!plan?.max_channels && plan.channels >= plan.max_channels;
  const [name, setName] = useState("");
  const [topic, setTopic] = useState("");
  const [priv, setPriv] = useState(false);
  const [error, setError] = useState("");
  const [dropped, setDropped] = useState(false);

  // Any change makes the last error stale (it described the name or settings that were tried)
  function typeName(raw: string) {
    const t = typedName(raw);
    setName(t.name);
    setDropped(t.dropped);
    setError("");
  }

  async function create(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return setError("Give the channel a name.");
    const { data, error } = await supabase.rpc("create_channel", { p_name: name, p_kind: priv ? "private" : "public", p_topic: topic });
    if (error) return setError(nameError(error.message));
    await reload();
    setActive(data);
    onClose();
  }

  return (
    <Modal title="Create a channel" onClose={onClose}>
      <form onSubmit={create} className="space-y-4">
        {full && (
          <UpgradeNote cap="channels" onDone={onClose} />
        )}
        <label className="block text-sm font-medium">
          Name
          <div className="relative mt-1.5">
            <span className="absolute top-2.5 left-3.5 text-zinc-400">#</span>
            <input
              className={`${input} pl-7`}
              value={name}
              onChange={(e) => typeName(e.target.value)}
              placeholder="e.g. plan-budget"
              autoFocus
              required
              aria-describedby={dropped ? "create-channel-name-rules" : undefined}
            />
          </div>
          {dropped && (
            <span id="create-channel-name-rules" role="status" className="mt-1 block text-xs font-normal text-zinc-500">
              {NAME_RULES}
            </span>
          )}
        </label>
        <label className="block text-sm font-medium">
          Topic <span className="font-normal text-zinc-400">(optional)</span>
          <input
            className={`${input} mt-1.5`}
            value={topic}
            maxLength={TOPIC_MAX}
            onChange={(e) => {
              setTopic(e.target.value);
              setError("");
            }}
          />
        </label>
        <label className="flex cursor-pointer items-center gap-3 rounded-xl bg-tm-surface p-3 text-sm">
          <input
            type="checkbox"
            checked={priv}
            onChange={(e) => {
              setPriv(e.target.checked);
              setError("");
            }}
            className="accent-tm-blue"
          />
          <span>
            <span className="font-medium">Make private</span>
            <span className="block text-xs text-zinc-500">Only invited people can view and join</span>
          </span>
        </label>
        {error && (
          <p role="alert" className="text-sm text-red-600">
            {error}
          </p>
        )}
        <div className="flex justify-end">
          <button className={btn} disabled={!name.trim()}>Create</button>
        </div>
      </form>
    </Modal>
  );
}

export function BrowseChannels({ onClose }: { onClose: () => void }) {
  const { memberships, setActive, reload, me } = useChat();
  const [all, setAll] = useState<(Channel & { channel_members: { count: number }[] })[]>([]);
  const [q, setQ] = useState("");
  // Archived channels are listed on their own, so they can still be found, read and (by members) unarchived
  const [archived, setArchived] = useState(false);

  useEffect(() => {
    supabase
      .from("channels")
      .select("*, channel_members(count)")
      .neq("kind", "dm")
      .eq("archived", archived)
      .eq("company_id", me.current_company_id)
      .order("name")
      .then(({ data }) => setAll((data as typeof all) ?? []));
  }, [me.current_company_id, archived]);

  const [error, setError] = useState("");
  // The channel being joined: its button shows "Joining…" and every Join is disabled, so a double click is one insert
  const [joining, setJoining] = useState<string | null>(null);
  async function open(c: Channel) {
    if (joining) return;
    // An archived channel opens read-only; joining it would add nothing but a sidebar entry that stays hidden
    if (!memberships[c.id] && !c.archived) {
      setError("");
      setJoining(c.id);
      const { error } = await supabase.from("channel_members").insert({ channel_id: c.id, user_id: me.id });
      if (error) {
        setJoining(null);
        return setError(friendlyError(error));
      }
      await reload();
    }
    setActive(c.id);
    onClose();
  }

  const shown = all.filter((c) => c.name?.includes(q.toLowerCase()));
  return (
    <Modal title="Browse channels" onClose={onClose}>
      <input className={input} placeholder="Search for channels" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
      <label className="mt-2 flex cursor-pointer items-center gap-2 text-sm text-zinc-500">
        <input type="checkbox" checked={archived} onChange={(e) => setArchived(e.target.checked)} className="accent-tm-blue" />
        Show archived channels
      </label>
      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
      <ul className="mt-3 max-h-80 space-y-1 overflow-y-auto">
        {shown.map((c) => (
          <li key={c.id} className="flex items-center gap-3 rounded-xl px-3 py-2.5 transition hover:bg-tm-surface">
            <div className="min-w-0 flex-1">
              <div className="font-medium">
                <ChannelIcon kind={c.kind} size={14} className="inline align-[-2px] text-zinc-400" /> {c.name}
              </div>
              <div className="truncate text-xs text-zinc-500">
                {plural(c.channel_members[0]?.count ?? 0, "member")}
                {c.topic && ` · ${c.topic}`}
              </div>
            </div>
            <button className={`${memberships[c.id] || c.archived ? btnGhost : btn} group inline-flex items-center justify-center gap-2`} onClick={() => open(c)} disabled={!!joining} aria-busy={joining === c.id}>
              {joining === c.id ? "Joining…" : memberships[c.id] ? <>Open <ForwardArrow /></> : c.archived ? "View" : "Join"}
            </button>
          </li>
        ))}
        {shown.length === 0 && <li className="py-6 text-center text-sm text-zinc-500">{archived ? "No archived channels found." : "No channels found."}</li>}
      </ul>
    </Modal>
  );
}

export function PeoplePicker({ exclude, picked, setPicked }: { exclude: string[]; picked: string[]; setPicked: (ids: string[]) => void }) {
  const { me, profiles, online, away } = useChat();
  const [q, setQ] = useState("");
  const people = Object.values(profiles).filter((p) => !exclude.includes(p.id) && (displayName(p) + p.username).toLowerCase().includes(q.toLowerCase()));
  return (
    <>
      {picked.length > 0 && (
        <div className="mb-2 flex flex-wrap gap-1">
          {picked.map((id) => (
            <button key={id} onClick={() => setPicked(picked.filter((x) => x !== id))} className="tm-pop rounded-lg bg-tm-blue-light px-2 py-0.5 text-sm text-tm-blue-dark">
              {displayName(profiles[id])} ✕
            </button>
          ))}
        </div>
      )}
      <input className={input} placeholder="Search by name" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
      <ul className="mt-2 max-h-64 space-y-0.5 overflow-y-auto">
        {people.map((p) => {
          const on = picked.includes(p.id);
          return (
            <li key={p.id}>
              {/* Picked rows keep their own color on hover (hover:bg-tm-surface used to replace it, so picked and
                  hovered looked the same) and carry a tick */}
              <button
                onClick={() => setPicked(on ? picked.filter((x) => x !== p.id) : [...picked, p.id])}
                aria-pressed={on}
                className={`flex w-full items-center gap-2.5 rounded-xl px-2.5 py-1.5 text-left transition ${on ? "bg-tm-blue-light text-tm-blue-dark" : "hover:bg-tm-surface"}`}
              >
                <Avatar profile={p} size={28} online={online.has(p.id)} away={away.has(p.id)} />
                <span className="min-w-0 shrink truncate font-medium">{displayName(p)}</span>
                {p.id === me.id && <span className="shrink-0 text-sm text-zinc-400">(you)</span>}
                <span className="min-w-0 shrink-[2] truncate text-sm text-zinc-400">@{p.username}</span>
                <StatusBadge profile={p} />
                {on && <Icon name="check" size={16} className="ml-auto shrink-0 text-tm-blue" />}
              </button>
            </li>
          );
        })}
      </ul>
    </>
  );
}

export function NewDM({ onClose }: { onClose: () => void }) {
  const { reload, setActive } = useChat();
  const [picked, setPicked] = useState<string[]>([]);
  const [error, setError] = useState("");

  async function start() {
    const { data, error } = await supabase.rpc("get_or_create_dm", { p_user_ids: picked });
    if (error) return setError(error.message);
    await reload();
    setActive(data);
    onClose();
  }

  return (
    <Modal title="New message" onClose={onClose}>
      <PeoplePicker exclude={[]} picked={picked} setPicked={setPicked} />
      {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
      <div className="mt-4 flex justify-end">
        <button className={btn} disabled={picked.length === 0} onClick={start}>
          Go to conversation
        </button>
      </div>
    </Modal>
  );
}

type Tab = DetailsTab | "pinned" | "files" | "integrations";

export function ChannelDetails({ channel, initialTab = "about", onClose }: { channel: Channel; initialTab?: DetailsTab; onClose: () => void }) {
  const { me, company, profiles, online, away, memberships, reload, setActive, updateMembership, channelTitle, showMember, superAdmin } = useChat();
  const closeDm = useCloseDm();
  const [tab, setTab] = useState<Tab>(initialTab);
  const [members, setMembers] = useState<string[]>([]);
  // Only what this person is editing is held locally (null: show the live value). Each field saves on its own,
  // so a stale copy of the other field can never be written back over someone else's change.
  const [topicEdit, setTopic] = useState<string | null>(null);
  const [nameEdit, setName] = useState<string | null>(null);
  const topic = topicEdit ?? channel.topic;
  const name = nameEdit ?? channel.name ?? "";
  const [adding, setAdding] = useState<string[] | null>(null);
  const [error, setError] = useState("");
  const [nameDropped, setNameDropped] = useState(false);
  const mem = memberships[channel.id];
  const isDM = channel.kind === "dm";
  const general = isGeneral(channel);

  // Refetched when anyone joins or leaves, so the list doesn't go stale while the details stay open.
  // DELETE can't be filtered by channel (the old row only carries its key), so every removal triggers a refetch.
  useEffect(() => {
    const load = () =>
      supabase
        .from("channel_members")
        .select("user_id")
        .eq("channel_id", channel.id)
        .then(({ data }) => setMembers((data ?? []).map((r) => r.user_id)));
    load();
    const ch = supabase
      .channel(`details-members:${channel.id}:${Math.random().toString(36).slice(2)}`)
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "channel_members", filter: `channel_id=eq.${channel.id}` }, load)
      .on("postgres_changes", { event: "DELETE", schema: "public", table: "channel_members" }, load)
      .subscribe();
    return () => {
      supabase.removeChannel(ch);
    };
  }, [channel.id]);

  async function saveField(field: "name" | "topic") {
    setError("");
    const patch: Partial<Channel> = {};
    if (field === "topic") {
      if (topicEdit === null) return;
      if (topicEdit !== channel.topic) patch.topic = topicEdit;
    } else {
      if (nameEdit === null || isDM || general) return;
      setNameDropped(false);
      // The same rules as creating a channel (the database applies them too)
      const next = typedName(nameEdit).name.trim().replace(/\s+/g, "-");
      if (!next) {
        setName(null);
        return setError("Channel names can't be empty.");
      }
      if (next !== channel.name) patch.name = next;
    }
    if (!Object.keys(patch).length) return field === "topic" ? setTopic(null) : setName(null);
    const { error } = await supabase.from("channels").update(patch).eq("id", channel.id);
    if (error) return setError(nameError(error.message));
    if (field === "topic") setTopic(null);
    else setName(null);
  }
  async function addPeople() {
    if (adding?.length) {
      // A failed insert (someone just left the company, a guest) used to close the picker as if it had worked
      setError("");
      const { error } = await supabase.from("channel_members").insert(adding.map((user_id) => ({ channel_id: channel.id, user_id })));
      if (error) return setError(error.message);
      setMembers([...members, ...adding]);
    }
    setAdding(null);
  }
  async function leave() {
    // Only a private channel needs a word first: getting back in takes someone inside to add you
    if (channel.kind === "private" && !(await askConfirm(`Leave #${channel.name}? It's private, so someone in it will have to add you back.`, { title: "Leave channel?", confirmLabel: "Leave" }))) return;
    const { error } = await supabase.from("channel_members").delete().match({ channel_id: channel.id, user_id: me.id });
    if (error) return setError(error.message);
    setActive(null);
    await reload();
    onClose();
  }
  // As the server has it: only while in the channel, and not as a guest
  const isCreator = !!mem && channel.created_by === me.id && me.role === "member";
  // The channel's creator, unless the owner turned that off, and the owner and admins. The owner can only be
  // removed from public channels, if they allowed it (remove_channel_member() checks all of it too).
  const manages = isAdmin(me) || (isCreator && can(me, company, "remove_from_channels"));
  const canRemove = (id: string) => !isDM && !general && manages && id !== me.id && (profiles[id]?.role !== "owner" || (channel.kind === "public" && can(me, company, "remove_owner")));
  async function removePerson(id: string) {
    const who = displayName(profiles[id]);
    const after = channel.kind === "private" ? "They'll lose access to it and its history until a member adds them back." : "The channel is public, so they can join it again.";
    if (!(await askConfirm(`Remove ${who} from #${channel.name}? ${after}`, { title: "Remove from channel?", confirmLabel: "Remove", danger: true }))) return;
    const { error } = await supabase.rpc("remove_channel_member", { p_channel: channel.id, p_user: id });
    if (error) return void showAlert(friendlyError(error), `Couldn't remove ${who}`);
    setMembers((ms) => ms.filter((m) => m !== id));
  }
  async function archive() {
    if (!channel.archived && !(await askConfirm(`Archive #${channel.name}? Its history stays readable but nobody can post.`, { confirmLabel: "Archive" }))) return;
    const { error } = await supabase.from("channels").update({ archived: !channel.archived }).eq("id", channel.id);
    if (error) return setError(error.message);
    onClose();
  }
  // The channel's creator, and the owner and admins (delete_channel() checks too). Typed to confirm: unlike archiving, nothing is left to bring back.
  async function remove() {
    const typed = await askText("Delete channel", `This permanently deletes #${channel.name} for everyone, with every message and file in it. This can't be undone; archive it instead to keep the history. Type the channel name "${channel.name}" to confirm.`, channel.name ?? "", {
      confirmLabel: "Delete channel",
      danger: true,
      expect: channel.name ?? "",
    });
    if (typed === null) return;
    setError("");
    const { error } = await supabase.rpc("delete_channel", { p_id: channel.id });
    if (error) return setError(friendlyError(error));
    setActive(null);
    await reload();
    usageChanged();
    onClose();
  }
  // One way only: making a private channel public would open its history to the whole company
  async function makePrivate() {
    if (!(await askConfirm(`Make #${channel.name} private? Only its current members will see it and its history, and new people have to be added by a member. You can't make it public again.`, { title: "Make channel private?", confirmLabel: "Make private" }))) return;
    setError("");
    const { error } = await supabase.from("channels").update({ kind: "private" }).eq("id", channel.id);
    if (error) return setError(friendlyError(error));
    await reload();
  }
  async function convert() {
    const n = await askText("Convert to private channel", "Name for the new private channel:", "e.g. project-team");
    if (!n) return;
    const { error } = await supabase.rpc("convert_dm_to_channel", { p_id: channel.id, p_name: slug(n) });
    if (error) return setError(nameError(error.message));
    await reload();
    onClose();
  }

  const tabs: [Tab, string][] = [
    ["about", "About"],
    ["members", `Members ${members.length || ""}`],
    ["pinned", "Pinned"],
    ["files", "Files"],
  ];
  if (!isDM && superAdmin) tabs.push(["integrations", "Integrations"]);

  return (
    <SidePanel
      wide
      title={
        isDM ? (
          channelTitle(channel)
        ) : (
          <>
            <ChannelIcon kind={channel.kind} size={17} className="text-zinc-500" />
            <span className="truncate">{channel.name}</span>
          </>
        )
      }
      onClose={onClose}
    >
      <Tabs tabs={tabs} value={tab} onChange={setTab} />
      <div className="tm-fade min-h-64" key={tab}>
        {tab === "about" && (
          <div className="space-y-4">
            {!isDM && (
              <label className="block text-sm font-medium">
                Channel name
                <input
                  className={`${input} mt-1.5`}
                  value={name}
                  readOnly={general || !mem}
                  onChange={(e) => {
                    const t = typedName(e.target.value);
                    setName(t.name);
                    setNameDropped(t.dropped);
                    setError("");
                  }}
                  onBlur={() => saveField("name")}
                />
                {general && <span className="mt-1 block text-xs font-normal text-zinc-400">#general is the channel everyone is in. It can&apos;t be renamed, archived, deleted or left.</span>}
                {nameDropped && (
                  <span role="status" className="mt-1 block text-xs font-normal text-zinc-500">
                    {NAME_RULES}
                  </span>
                )}
              </label>
            )}
            {!isDM && (
              <label className="block text-sm font-medium">
                Topic
                <input className={`${input} mt-1.5`} value={topic} maxLength={TOPIC_MAX} readOnly={!mem} onChange={(e) => setTopic(e.target.value)} onBlur={() => saveField("topic")} placeholder="Add a topic" />
              </label>
            )}
            {/* Your own settings for the conversation, so only for its members (super admins can open any of them) */}
            {mem && (
              <div>
                <div className="mb-1.5 text-sm font-medium">Notifications</div>
                <div className="grid grid-cols-4 gap-1 rounded-xl bg-tm-surface p-1 text-sm">
                  {(["default", "all", "mentions", "nothing"] as Membership["notify"][]).map((n) => (
                    <button
                      key={n}
                      onClick={() => updateMembership(channel.id, { notify: n })}
                      className={`rounded-lg py-1.5 capitalize transition ${mem?.notify === n ? "tm-raised bg-tm-card text-tm-blue" : "text-zinc-500 hover:text-zinc-800"}`}
                    >
                      {n === "default" ? "Default" : n === "all" ? "All" : n === "mentions" ? "Mentions" : "Off"}
                    </button>
                  ))}
                </div>
                <p className="mt-1 text-xs text-zinc-400">Default: every message in DMs, only mentions in channels.</p>
              </div>
            )}
            {error && <p className="text-sm text-red-600">{error}</p>}
            {mem && (
              <div className="flex flex-wrap gap-2 pt-2">
                <button className={btnGhost} onClick={() => updateMembership(channel.id, { starred: !mem.starred })}>
                  <span className="inline-flex items-center gap-1.5">
                    <Icon name="star" size={15} filled={mem.starred} />
                    {mem.starred ? "Unstar" : "Star"}
                  </span>
                </button>
                <button className={btnGhost} onClick={() => updateMembership(channel.id, { muted: !mem.muted })}>
                  <span className="inline-flex items-center gap-1.5">
                    <Icon name={mem.muted ? "bell" : "bellOff"} size={15} />
                    {mem.muted ? "Unmute" : "Mute"}
                  </span>
                </button>
                {isDM && members.length > 2 && (
                  <button className={btnGhost} onClick={convert}>
                    Convert to private channel
                  </button>
                )}
                {/* Hides it from this person's sidebar until a new message arrives; the history and membership stay */}
                {/* Not your own DM: it stays pinned in the DM lists */}
                {isDM && members.length > 1 && (
                  <button
                    className={btnGhost}
                    onClick={() => {
                      closeDm(channel.id);
                      onClose();
                    }}
                  >
                    <span className="inline-flex items-center gap-1.5">
                      <Icon name="x" size={15} />
                      Close conversation
                    </span>
                  </button>
                )}
                {!isDM && !general && (
                  <>
                    {channel.kind === "public" && (
                      <button className={btnGhost} onClick={makePrivate}>
                        <span className="inline-flex items-center gap-1.5">
                          <Icon name="lock" size={15} />
                          Make private
                        </span>
                      </button>
                    )}
                    <button className={btnGhost} onClick={archive}>
                      <span className="inline-flex items-center gap-1.5">
                        <Icon name="archive" size={15} />
                        {channel.archived ? "Unarchive" : "Archive"}
                      </span>
                    </button>
                    <button className={`${btnGhost} text-red-600`} onClick={leave}>
                      Leave channel
                    </button>
                  </>
                )}
              </div>
            )}
            {/* Not only for members: a super admin can open any channel */}
            {!isDM && !general && (isAdmin(me) || isCreator) && (
              <button className={`${btnGhost} text-red-600`} onClick={remove}>
                <span className="inline-flex items-center gap-1.5">
                  <Icon name="trash" size={15} />
                  Delete channel
                </span>
              </button>
            )}
          </div>
        )}

        {tab === "members" && (
          <>
            {!isDM && mem && (
              <button className="mb-2 text-sm font-medium text-tm-blue hover:underline" onClick={() => setAdding([])}>
                + Add people
              </button>
            )}
            <ul className="space-y-0.5">
              {members.map((id) => (
                <li key={id} className="flex items-center gap-1">
                  {/* Opens the person's profile in the pane in place of these details */}
                  <button onClick={() => showMember(id)} className="flex min-w-0 flex-1 items-center gap-2.5 rounded-xl px-2 py-1.5 text-left transition hover:bg-tm-surface">
                    <Avatar profile={profiles[id]} size={30} online={online.has(id)} away={away.has(id)} />
                    <span className="font-medium">{displayName(profiles[id])}</span>
                    {id === me.id && <span className="text-sm text-zinc-400">(you)</span>}
                    <InCallIcon userId={id} />
                    <StatusBadge profile={profiles[id]} withText />
                  </button>
                  {canRemove(id) && (
                    <button onClick={() => removePerson(id)} title="Remove from channel" aria-label={`Remove ${displayName(profiles[id])} from channel`} className="shrink-0 rounded-lg p-1.5 text-zinc-400 transition hover:bg-tm-surface hover:text-red-600">
                      <Icon name="x" size={15} />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </>
        )}

        {tab === "pinned" && <PinnedList channelId={channel.id} />}
        {tab === "files" && <FilesList channelId={channel.id} />}
        {tab === "integrations" && superAdmin && <Webhooks channelId={channel.id} />}
      </div>
      {adding && (
        <Modal
          title={`Add people to #${channel.name}`}
          onClose={() => {
            setAdding(null);
            setError("");
          }}
        >
          <PeoplePicker exclude={members} picked={adding} setPicked={setAdding} />
          {error && <p className="mt-2 text-sm text-red-600">{error}</p>}
          <div className="mt-4 flex justify-end">
            <button className={btn} disabled={!adding.length} onClick={addPeople}>
              Add
            </button>
          </div>
        </Modal>
      )}
    </SidePanel>
  );
}

function PinnedList({ channelId }: { channelId: string }) {
  const { profiles, setActive } = useChat();
  const [pins, setPins] = useState<Message[] | null>(null);
  useEffect(() => {
    supabase
      .from("messages")
      .select("*")
      .eq("channel_id", channelId)
      .not("pinned_at", "is", null)
      .is("deleted_at", null)
      .order("pinned_at", { ascending: false })
      .then(({ data }) => setPins((data as Message[]) ?? []));
  }, [channelId]);
  if (!pins) return <RowSkeleton count={3} size={0} />;
  if (!pins.length) return <Empty icon="pin" text="No pinned messages yet. Use ⋯ → Pin on any message." />;
  return (
    <ul className="max-h-80 space-y-2 overflow-y-auto">
      {pins.map((m) => (
        <li key={m.id}>
          <button onClick={() => setActive(channelId, m.id)} className="w-full rounded-xl bg-tm-surface p-3 text-left transition hover:bg-tm-blue-light/60">
            <div className="text-xs text-zinc-400">
              {m.bot_name ?? displayName(profiles[m.user_id])} · {timeOf(m.created_at)}
            </div>
            <div className="line-clamp-2 text-sm">{m.body || "Attachment"}</div>
          </button>
        </li>
      ))}
    </ul>
  );
}

function FilesList({ channelId }: { channelId: string }) {
  const { profiles, setActive } = useChat();
  const [msgs, setMsgs] = useState<Message[] | null>(null);
  useEffect(() => {
    supabase
      .from("messages")
      .select("*")
      .eq("channel_id", channelId)
      .neq("attachments", "[]")
      .is("deleted_at", null)
      .order("created_at", { ascending: false })
      .limit(100)
      .then(({ data }) => setMsgs((data as Message[]) ?? []));
  }, [channelId]);
  if (!msgs) return <RowSkeleton count={4} size={36} />;
  const files = msgs.flatMap((m) => m.attachments.map((a) => ({ a, m })));
  if (!files.length) return <Empty icon="folder" text="No files shared here yet." />;
  return (
    <ul className="max-h-80 space-y-1 overflow-y-auto">
      {files.map(({ a, m }) => (
        <li key={a.path}>
          <button onClick={() => setActive(channelId, m.id)} className="flex w-full items-center gap-3 rounded-xl px-2 py-2 text-left transition hover:bg-tm-surface">
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-tm-blue-light text-[10px] font-bold text-tm-blue uppercase">{a.name.split(".").pop()?.slice(0, 4)}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-sm font-medium">{a.name}</span>
              <span className="text-xs text-zinc-400">
                {fileSize(a.size)} · {displayName(profiles[m.user_id])}
              </span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

function Webhooks({ channelId }: { channelId: string }) {
  const { profiles } = useChat();
  const [hooks, setHooks] = useState<Webhook[]>([]);
  const [name, setName] = useState("");
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    supabase
      .from("channel_webhooks")
      .select("*")
      .eq("channel_id", channelId)
      .order("created_at")
      .then(({ data }) => setHooks((data as Webhook[]) ?? []));
  }, [channelId]);

  const url = (h: Webhook) => domainHref("app", `/api/webhooks/${h.token}`);

  async function add(e: React.FormEvent) {
    e.preventDefault();
    const { data } = await supabase.from("channel_webhooks").insert({ channel_id: channelId, name: name.trim() }).select().single();
    if (data) setHooks([...hooks, data as Webhook]);
    setName("");
    usageChanged();
  }
  async function remove(id: string) {
    if (!(await askConfirm("Delete this webhook? Anything using its URL will stop posting.", { confirmLabel: "Delete", danger: true }))) return;
    await supabase.from("channel_webhooks").delete().eq("id", id);
    usageChanged();
    setHooks(hooks.filter((h) => h.id !== id));
  }
  function copy(h: Webhook) {
    navigator.clipboard.writeText(url(h));
    setCopied(h.id);
    setTimeout(() => setCopied(null), 1500);
  }

  return (
    <div className="space-y-4">
      <p className="text-sm text-zinc-500">
        Incoming webhooks let other systems post into this channel. Send a POST with JSON <code className="tm-code">{`{"text": "Hello"}`}</code> to the URL. Add
        <code className="tm-code">username</code> to override the sender name.
      </p>
      <form onSubmit={add} className="flex gap-2">
        <input className={input} placeholder="Webhook name, e.g. Deploy bot" value={name} onChange={(e) => setName(e.target.value)} required />
        <button className={btn}>Add</button>
      </form>
      <ul className="space-y-2">
        {hooks.map((h) => (
          <li key={h.id} className="tm-fade rounded-xl border border-tm-line p-3">
            <div className="flex items-center gap-2">
              <Icon name="zap" size={17} className="text-zinc-500" />
              <span className="font-medium">{h.name}</span>
              <span className="text-xs text-zinc-400">by {displayName(profiles[h.created_by])}</span>
              <button onClick={() => remove(h.id)} className="ml-auto rounded-lg px-2 py-0.5 text-xs text-red-600 transition hover:bg-red-50">
                Delete
              </button>
            </div>
            <div className="mt-2 flex items-center gap-2">
              <code className="flex-1 truncate rounded-lg bg-tm-surface px-2 py-1.5 font-mono text-xs text-zinc-600">{url(h)}</code>
              <button onClick={() => copy(h)} className="rounded-lg bg-tm-blue-light px-2.5 py-1.5 text-xs font-medium text-tm-blue transition hover:bg-tm-blue/15">
                {copied === h.id ? "Copied ✓" : "Copy URL"}
              </button>
            </div>
            <details className="mt-2 text-xs text-zinc-500">
              <summary className="cursor-pointer select-none">Example</summary>
              <pre className="tm-pre mt-1">{`curl -X POST ${url(h)} \\\n  -H "Content-Type: application/json" \\\n  -d '{"text": "Build passed ✅"}'`}</pre>
            </details>
          </li>
        ))}
      </ul>
    </div>
  );
}

const Empty = ({ icon, text }: { icon: IconName; text: string }) => (
  <div className="flex flex-col items-center gap-2 py-12 text-center text-sm text-zinc-400">
    <Icon name={icon} size={30} className="text-zinc-300" />
    {text}
  </div>
);
