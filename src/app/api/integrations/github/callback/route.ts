import { done, finish } from "@/lib/integrations";
import { rpc } from "@/lib/stripe";

const MAX_REPOS = 1000;

async function github<T>(token: string, path: string): Promise<T> {
  const res = await fetch(`https://api.github.com${path}`, {
    headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "User-Agent": "Workchime" },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
  return res.json();
}

type Repo = { id: number; full_name: string; permissions?: { admin?: boolean } };

// GitHub sends the admin back here. Their token is used once, to see which repositories with the app installed they
// administer, and is then dropped: reading a repository isn't enough to send its activity to a workspace.
export async function GET(req: Request) {
  try {
    const f = await finish(req, "github");
    if (!f) return done(req, "github", "failed");
    const res = await fetch("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify({ client_id: process.env.GITHUB_APP_CLIENT_ID, client_secret: process.env.GITHUB_APP_CLIENT_SECRET, code: f.code, redirect_uri: f.redirect, code_verifier: f.verifier }),
      signal: AbortSignal.timeout(15_000),
    });
    const { access_token: token } = (await res.json().catch(() => ({}))) as { access_token?: string };
    if (!token) throw new Error(`GitHub sign-in answered ${res.status}`);

    const repos: { id: number; full_name: string }[] = [];
    const { installations } = await github<{ installations: { id: number }[] }>(token, "/user/installations?per_page=100");
    for (const i of installations)
      for (let page = 1; repos.length < MAX_REPOS; page++) {
        const { repositories } = await github<{ repositories: Repo[] }>(token, `/user/installations/${i.id}/repositories?per_page=100&page=${page}`);
        repos.push(...repositories.filter((r) => r.permissions?.admin).map((r) => ({ id: r.id, full_name: r.full_name })));
        if (repositories.length < 100) break;
      }
    await rpc(f.db, "save_github_repos", { p_company: f.companyId, p_user: f.userId, p_repos: repos });
    return done(req, "github", repos.length ? "ok" : "none");
  } catch (e) {
    console.error("github callback:", e instanceof Error ? e.message : e);
    return done(req, "github", "failed");
  }
}
