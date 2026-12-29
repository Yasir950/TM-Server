import { supabase } from "@/lib/supabase";

// Admin > Data export: everything the person may export, as one ZIP put together in the browser. export_start() checks
// the permission and writes it to the audit log; export_messages() hands out the messages page by page.

const table = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (b: Uint8Array) => {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = table[(c ^ b[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};

// A ZIP without compression
export function zip(files: { name: string; text: string }[]) {
  const enc = new TextEncoder();
  const parts: Uint8Array<ArrayBuffer>[] = [];
  const directory: Uint8Array<ArrayBuffer>[] = [];
  let offset = 0;
  for (const f of files) {
    const name = enc.encode(f.name);
    const data = enc.encode(f.text);
    const crc = crc32(data);
    const header = (central: boolean) => {
      const h = new DataView(new ArrayBuffer(central ? 46 : 30));
      let p = 0;
      const u16 = (v: number) => (h.setUint16(p, v, true), (p += 2));
      const u32 = (v: number) => (h.setUint32(p, v, true), (p += 4));
      u32(central ? 0x02014b50 : 0x04034b50);
      if (central) u16(20);
      u16(20);
      u16(0x0800); // names are UTF-8
      u16(0);
      u16(0);
      u16(0x21); // 1980-01-01
      u32(crc);
      u32(data.length);
      u32(data.length);
      u16(name.length);
      u16(0);
      if (central) {
        u16(0);
        u16(0);
        u16(0);
        u32(0);
        u32(offset);
      }
      return new Uint8Array(h.buffer);
    };
    directory.push(header(true), name);
    parts.push(header(false), name, data);
    offset += 30 + name.length + data.length;
  }
  const size = directory.reduce((n, d) => n + d.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, size, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...directory, new Uint8Array(end.buffer)], { type: "application/zip" });
}

type File = { path?: string; name?: string; size?: number; versions?: File[] };
type Row = { id: string; channel_id: string; created_at: string; attachments: File[] | null };
// A cell starting with = + - or @ would run as a formula in a spreadsheet
const csv = (v: unknown) => `"${String(v ?? "").replace(/^([=+\-@\t\r])/, "'$1").replace(/"/g, '""')}"`;
const LINK_DAYS = 7;

export async function exportWorkspace(progress: (text: string) => void) {
  const { data: start, error } = await supabase.rpc("export_start");
  if (error) throw error;
  const info = start as { company: { handle: string }; exported_at: string; members: unknown[]; channels: { id: string; name: string | null; kind: string }[] };
  const byChannel = new Map<string, string[]>();
  const files: { message: string; channel: string; at: string; file: File }[] = [];
  let last: Row | undefined;
  let count = 0;
  for (;;) {
    const { data, error } = await supabase.rpc("export_messages", { p_after: last?.created_at ?? null, p_after_id: last?.id ?? null });
    if (error) throw error;
    const rows = data as Row[];
    if (!rows.length) break;
    for (const m of rows) {
      if (!byChannel.has(m.channel_id)) byChannel.set(m.channel_id, []);
      byChannel.get(m.channel_id)!.push(JSON.stringify(m));
      for (const a of m.attachments ?? []) for (const file of [a, ...(a.versions ?? [])]) if (file.path) files.push({ message: m.id, channel: m.channel_id, at: m.created_at, file });
    }
    count += rows.length;
    last = rows[rows.length - 1];
    progress(`${count.toLocaleString()} messages…`);
  }
  const links = new Map<string, string>();
  for (let i = 0; i < files.length; i += 200) {
    const { data, error } = await supabase.storage.from("attachments").createSignedUrls(files.slice(i, i + 200).map((f) => f.file.path!), LINK_DAYS * 86400);
    if (error) throw error;
    for (const l of data) if (l.path && l.signedUrl) links.set(l.path, l.signedUrl);
    progress(`${Math.min(i + 200, files.length).toLocaleString()} of ${files.length.toLocaleString()} files…`);
  }
  const json = (v: unknown) => JSON.stringify(v, null, 2);
  const blob = zip([
    { name: "company.json", text: json({ ...info.company, exported_at: info.exported_at }) },
    { name: "members.json", text: json(info.members) },
    { name: "channels.json", text: json(info.channels) },
    ...info.channels.map((c) => ({ name: `messages/${c.name ?? "direct-message"}-${c.id.slice(0, 8)}.jsonl`, text: (byChannel.get(c.id) ?? []).join("\n") })),
    {
      name: "files.csv",
      text: [["name", "size", "channel_id", "message_id", "date", `download (works for ${LINK_DAYS} days)`], ...files.map((f) => [f.file.name, f.file.size, f.channel, f.message, f.at, links.get(f.file.path!) ?? "missing"])]
        .map((r) => r.map(csv).join(","))
        .join("\r\n"),
    },
  ]);
  const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(blob), download: `${info.company.handle}-export-${info.exported_at.slice(0, 10)}.zip` });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  return { messages: count, files: files.length };
}
