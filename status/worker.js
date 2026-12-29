// Checks Workchime from outside every minute (scheduled) and shows the result (fetch). No dependencies, no build.

const TIMEOUT = 10_000;
const DAYS = 90;
// An incident opens at the second failed minute in a row, so one lost request isn't reported as an outage. The failed
// minute still counts in the uptime figure.
const OPEN_AFTER = 2;
// Without a check for this long the page says that it doesn't know, instead of showing the last good result
const STALE = 5 * 60_000;

const good = async (res) => res.ok;
export const services = (env) => {
  const anon = { apikey: env.SUPABASE_ANON_KEY };
  return [
    { id: "website", name: "Website", url: env.SITE_URL, ok: async (res) => res.ok && (await res.text()).includes("Workchime") },
    { id: "app", name: "Web app", url: `${env.APP_URL}/api/version`, ok: async (res) => res.ok && "version" in (await res.json()) },
    { id: "auth", name: "Sign-in", url: `${env.SUPABASE_URL}/auth/v1/health`, headers: anon, ok: good },
    // The plans table is public; reading it needs the API and the database to work
    { id: "data", name: "Messages and data", url: `${env.SUPABASE_URL}/rest/v1/plans?select=id&limit=1`, headers: anon, ok: async (res) => res.ok && Array.isArray(await res.json()) },
  ];
};

async function probe(s) {
  const from = Date.now();
  try {
    const res = await fetch(s.url, { headers: { "User-Agent": "workchime-status", ...s.headers }, signal: AbortSignal.timeout(TIMEOUT), cache: "no-store" });
    return { up: await s.ok(res), ms: Date.now() - from };
  } catch {
    return { up: false, ms: null };
  }
}

export async function check(env, now = Date.now()) {
  const list = services(env);
  const day = new Date(now).toISOString().slice(0, 10);
  const results = await Promise.all(list.map(probe));
  const { results: rows } = await env.DB.prepare("select service, failing from latest").all();
  const before = Object.fromEntries(rows.map((r) => [r.service, r.failing]));
  const sql = [];
  list.forEach((s, i) => {
    const { up, ms } = results[i];
    const failing = up ? 0 : (before[s.id] ?? 0) + 1;
    sql.push(env.DB.prepare("insert into days (service, day, ok, total) values (?1, ?2, ?3, 1) on conflict (service, day) do update set ok = ok + ?3, total = total + 1").bind(s.id, day, up ? 1 : 0));
    sql.push(env.DB.prepare("insert into latest (service, up, failing, ms, checked_at) values (?1, ?2, ?3, ?4, ?5) on conflict (service) do update set up = ?2, failing = ?3, ms = ?4, checked_at = ?5").bind(s.id, up ? 1 : 0, failing, ms, now));
    if (up) sql.push(env.DB.prepare("update incidents set ended_at = ?2 where service = ?1 and ended_at is null").bind(s.id, now));
    else if (failing >= OPEN_AFTER) sql.push(env.DB.prepare("insert or ignore into incidents (service, started_at) values (?1, ?2)").bind(s.id, now - (failing - 1) * 60_000));
  });
  await env.DB.batch(sql);
}

export async function summary(env, now = Date.now()) {
  const since = new Date(now - (DAYS - 1) * 86_400_000).toISOString().slice(0, 10);
  const [latest, days, incidents] = await env.DB.batch([
    env.DB.prepare("select * from latest"),
    env.DB.prepare("select service, day, ok, total from days where day >= ?1 order by day").bind(since),
    env.DB.prepare("select service, started_at, ended_at from incidents where coalesce(ended_at, ?1) >= ?2 order by started_at desc limit 50").bind(now, now - DAYS * 86_400_000),
  ]);
  const list = services(env).map((s) => {
    const l = latest.results.find((x) => x.service === s.id);
    const mine = days.results.filter((d) => d.service === s.id);
    const [ok, total] = mine.reduce(([a, b], d) => [a + d.ok, b + d.total], [0, 0]);
    const open = incidents.results.some((i) => i.service === s.id && !i.ended_at);
    const known = l && now - l.checked_at < STALE;
    return {
      id: s.id,
      name: s.name,
      status: !known ? "unknown" : open ? "down" : "up",
      // Rounded down: 99.999% is never shown as 100%
      uptime: total ? Math.floor((ok / total) * 100_000) / 1000 : null,
      checks: total,
      since: mine[0]?.day ?? null,
      days: Object.fromEntries(mine.map((d) => [d.day, d.ok / d.total])),
    };
  });
  const name = Object.fromEntries(list.map((s) => [s.id, s.name]));
  return {
    status: list.some((s) => s.status === "down") ? "down" : list.some((s) => s.status === "unknown") ? "unknown" : "up",
    checked_at: Math.max(0, ...latest.results.map((l) => l.checked_at)) || null,
    services: list,
    incidents: incidents.results.map((i) => ({ service: name[i.service] ?? i.service, started_at: i.started_at, ended_at: i.ended_at })),
  };
}

const HEAD = { up: "All systems are working", down: "Some systems are down", unknown: "Checks are delayed" };
const WORD = { up: "Working", down: "Down", unknown: "Unknown" };
const COLOR = { up: "#15803d", down: "#dc2626", unknown: "#71717a" };
const when = (t) => `${new Date(t).toISOString().slice(0, 16).replace("T", " ")} UTC`;
const lasted = (a, b) => {
  const m = Math.max(1, Math.round((b - a) / 60_000));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
};

export function page(s, now = Date.now()) {
  const dates = Array.from({ length: DAYS }, (_, i) => new Date(now - (DAYS - 1 - i) * 86_400_000).toISOString().slice(0, 10));
  const bar = (v) => (v === undefined ? "none" : v >= 0.999 ? "ok" : v >= 0.95 ? "part" : "bad");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="refresh" content="60">
<title>Workchime status</title>
<style>
:root{color-scheme:light dark;--bg:#fff;--card:#fff;--text:#18181b;--muted:#71717a;--line:#e4e4e7;--none:#e4e4e7}
@media(prefers-color-scheme:dark){:root{--bg:#0f1115;--card:#17191f;--text:#f4f4f5;--muted:#a1a1aa;--line:#2a2d35;--none:#2a2d35}}
*{box-sizing:border-box}body{margin:0;background:var(--bg);color:var(--text);font:16px/1.5 system-ui,sans-serif}
main{max-width:760px;margin:0 auto;padding:40px 16px 64px}h1{font-size:20px;margin:0 0 24px}h2{font-size:18px;margin:40px 0 12px}
.now{border-radius:14px;color:#fff;padding:20px 24px;font-size:20px;font-weight:700}.now small{display:block;font-size:13px;font-weight:400;opacity:.9}
.card{background:var(--card);border:1px solid var(--line);border-radius:14px;padding:16px 20px;margin-top:12px}
.row{display:flex;justify-content:space-between;gap:12px;font-weight:600}.muted{color:var(--muted);font-size:13px}
.bars{display:flex;gap:2px;height:28px;margin:12px 0 6px}.bars i{flex:1;border-radius:2px;background:var(--none)}
.bars .ok{background:#22c55e}.bars .part{background:#f59e0b}.bars .bad{background:#dc2626}
@media(max-width:600px){.bars i:nth-child(-n+45){display:none}.long{display:none}}@media(min-width:601px){.short{display:none}}
a{color:inherit}
</style>
</head>
<body>
<main>
<h1>Workchime status</h1>
<div class="now" style="background:${COLOR[s.status]}">${HEAD[s.status]}<small>${s.checked_at ? `Last checked ${when(s.checked_at)}` : "No checks yet"}</small></div>
${s.services
  .map(
    (x) => `<section class="card">
<div class="row"><span>${x.name}</span><span style="color:${x.status === "unknown" ? "var(--muted)" : x.status === "up" ? "#16a34a" : "#ef4444"}">${WORD[x.status]}</span></div>
<div class="bars" aria-hidden="true">${dates.map((d) => `<i class="${bar(x.days[d])}" title="${d}: ${x.days[d] === undefined ? "not measured" : `${Math.floor(x.days[d] * 10_000) / 100}%`}"></i>`).join("")}</div>
<div class="row muted"><span class="long">90 days ago</span><span class="short">45 days ago</span><span>${x.uptime === null ? "Not measured yet" : `${x.uptime}% uptime since ${x.since}`}</span><span>Today</span></div>
</section>`,
  )
  .join("\n")}
<h2>Incidents in the last 90 days</h2>
${s.incidents.length ? s.incidents.map((i) => `<div class="card"><div class="row"><span>${i.service} was not working</span><span>${i.ended_at ? "Fixed" : "Ongoing"}</span></div><div class="muted">${when(i.started_at)} · ${i.ended_at ? `lasted ${lasted(i.started_at, i.ended_at)}` : `${lasted(i.started_at, now)} so far`}</div></div>`).join("\n") : '<p class="muted">None recorded.</p>'}
<p class="muted" style="margin-top:40px">Every service is checked once a minute from outside Workchime. This page runs on separate servers. <a href="/api">Data</a> · <a href="https://workchime.app">workchime.app</a></p>
</main>
</body>
</html>`;
}

const worker = {
  async scheduled(_event, env) {
    await check(env);
  },
  async fetch(req, env) {
    const { pathname } = new URL(req.url);
    if (req.method !== "GET" && req.method !== "HEAD") return new Response("Method not allowed", { status: 405 });
    if (pathname !== "/" && pathname !== "/api") return new Response("Not found", { status: 404 });
    const headers = { "Cache-Control": "public, max-age=30", "X-Content-Type-Options": "nosniff" };
    const data = await summary(env);
    if (pathname === "/api") return Response.json(data, { headers: { ...headers, "Access-Control-Allow-Origin": "*" } });
    return new Response(page(data), {
      headers: { ...headers, "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'" },
    });
  },
};

export default worker;
