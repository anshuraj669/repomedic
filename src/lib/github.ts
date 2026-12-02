import { Octokit } from "@octokit/rest";
import { env } from "@/lib/env";

let client: Octokit | undefined;

export function octokit(): Octokit {
  if (!client) {
    client = new Octokit({ auth: env().GITHUB_TOKEN, userAgent: "repomedic" });
  }
  return client;
}

export function parseRepoUrl(input: string): { owner: string; repo: string } | null {
  const trimmed = input.trim().replace(/\.git$/, "").replace(/\/+$/, "");
  const m =
    trimmed.match(/^https?:\/\/(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+)(?:\/.*)?$/i) ??
    trimmed.match(/^([\w.-]+)\/([\w.-]+)$/);
  if (!m) return null;
  return { owner: m[1], repo: m[2] };
}

export async function getRepoInfo(owner: string, repo: string) {
  const { data } = await octokit().repos.get({ owner, repo });
  return {
    defaultBranch: data.default_branch,
    private: data.private,
    canPush: Boolean(data.permissions?.push),
    htmlUrl: data.html_url,
  };
}

export function authedRemote(owner: string, repo: string): string {
  const token = env().GITHUB_TOKEN;
  return token
    ? `https://x-access-token:${token}@github.com/${owner}/${repo}.git`
    : `https://github.com/${owner}/${repo}.git`;
}

/** Strips any credential that might have leaked into a log line. */
export function redact(text: string): string {
  const token = env().GITHUB_TOKEN;
  let out = text.replace(/x-access-token:[^@\s]+@/g, "x-access-token:***@");
  if (token) out = out.split(token).join("***");
  return out;
}

export async function openPullRequest(args: {
  owner: string;
  repo: string;
  head: string;
  base: string;
  title: string;
  body: string;
}): Promise<string> {
  const { data } = await octokit().pulls.create({
    owner: args.owner,
    repo: args.repo,
    head: args.head,
    base: args.base,
    title: args.title,
    body: args.body,
    maintainer_can_modify: true,
  });
  return data.html_url;
}

/** Release notes between two versions for a GitHub-hosted package, newest last. */
export async function releaseNotesBetween(
  owner: string,
  repo: string,
  inRange: (tag: string) => boolean,
  maxChars = 60_000,
): Promise<{ tag: string; url: string; body: string }[]> {
  const out: { tag: string; url: string; body: string }[] = [];
  let total = 0;
  for await (const page of octokit().paginate.iterator(octokit().repos.listReleases, {
    owner,
    repo,
    per_page: 50,
  })) {
    for (const rel of page.data) {
      if (!inRange(rel.tag_name)) continue;
      const body = (rel.body ?? "").slice(0, 12_000);
      total += body.length;
      out.push({ tag: rel.tag_name, url: rel.html_url, body });
      if (total > maxChars) return out.reverse();
    }
    if (out.length > 40) break;
  }
  return out.reverse();
}

export async function fetchRepoFile(owner: string, repo: string, path: string): Promise<string | null> {
  try {
    const { data } = await octokit().repos.getContent({ owner, repo, path });
    if (!Array.isArray(data) && data.type === "file" && "content" in data) {
      return Buffer.from(data.content, "base64").toString("utf8");
    }
  } catch {
    /* missing */
  }
  return null;
}
