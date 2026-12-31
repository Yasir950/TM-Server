// What a GitHub webhook means for Workchime: the pull requests, issues and commits in it, and the message to post
export type Item = { kind: "pull_request" | "issue" | "commit"; url: string; ref: string; title: string; state: "" | "open" | "draft" | "merged" | "closed"; author: string; text: string };

type Subject = { number: number; title: string; html_url: string; state: string; body?: string | null; user?: { login?: string } | null };
type Payload = {
  action?: string;
  ref?: string;
  compare?: string;
  sender?: { login?: string };
  repository?: { id: number; full_name: string; default_branch?: string };
  pull_request?: Subject & { merged?: boolean; draft?: boolean; head?: { ref?: string } };
  issue?: Subject & { pull_request?: unknown };
  commits?: { id: string; message: string; url: string; author?: { name?: string } }[];
};

// Text from GitHub inside a Workchime message: it must not mention people here, break out of a link or add formatting
const plain = (s: string) =>
  s
    .replace(/\s+/g, " ")
    .replace(/[[\]`*~]/g, "")
    .replace(/@/g, "@\u200b")
    .trim()
    .slice(0, 200);
const link = (text: string, url: string) => (/^https:\/\/github\.com\/[^\s()]+$/.test(url) ? `[${plain(text) || "Open"}](${url})` : plain(text));

export function readGithubEvent(event: string, p: Payload): { items: Item[]; post: string | null } | null {
  const repo = p.repository;
  if (!repo) return null;
  const who = plain(p.sender?.login ?? "Someone");

  if (event === "pull_request" && p.pull_request) {
    const pr = p.pull_request;
    const state = pr.merged ? "merged" : pr.state === "closed" ? "closed" : pr.draft ? "draft" : "open";
    const verb = p.action === "opened" ? "opened" : p.action === "reopened" ? "reopened" : p.action === "closed" ? (pr.merged ? "merged" : "closed") : null;
    return {
      items: [{ kind: "pull_request", url: pr.html_url, ref: `#${pr.number}`, title: pr.title, state, author: pr.user?.login ?? "", text: `${pr.title}\n${pr.head?.ref ?? ""}\n${pr.body ?? ""}` }],
      post: verb && `${who} ${verb} pull request ${link(`#${pr.number} ${pr.title}`, pr.html_url)} in ${plain(repo.full_name)}`,
    };
  }
  if (event === "issues" && p.issue && !p.issue.pull_request) {
    const i = p.issue;
    const verb = p.action && ["opened", "reopened", "closed"].includes(p.action) ? p.action : null;
    return {
      items: [{ kind: "issue", url: i.html_url, ref: `#${i.number}`, title: i.title, state: i.state === "closed" ? "closed" : "open", author: i.user?.login ?? "", text: `${i.title}\n${i.body ?? ""}` }],
      post: verb && `${who} ${verb} issue ${link(`#${i.number} ${i.title}`, i.html_url)} in ${plain(repo.full_name)}`,
    };
  }
  if (event === "push" && p.commits?.length) {
    const branch = p.ref?.replace(/^refs\/heads\//, "") ?? "";
    const title = (m: string) => m.split("\n")[0];
    const n = p.commits.length;
    return {
      items: p.commits.slice(0, 200).map((c) => ({ kind: "commit", url: c.url, ref: c.id.slice(0, 7), title: title(c.message), state: "", author: c.author?.name ?? "", text: c.message })),
      // Pushes to other branches show up with their pull request
      post:
        branch && branch === repo.default_branch
          ? [`${who} pushed ${n === 1 ? "1 commit" : `${n} commits`} to ${plain(branch)} in ${plain(repo.full_name)}`, ...p.commits.slice(-5).map((c) => `• ${link(title(c.message), c.url)}`)].join("\n")
          : null,
    };
  }
  return null;
}
