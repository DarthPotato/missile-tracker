// Small GitHub calls for the watch workflow, with fetch so they run on any
// runner (a self-hosted one may not have the gh CLI). Needs GITHUB_TOKEN and
// GITHUB_REPOSITORY, which Actions provides.
//
//   tsx scripts/pipeline/github.ts open-pr <branch>   prints "true" if a PR from <branch> is open
//   tsx scripts/pipeline/github.ts flag <file.md>      adds the file to the "Sources to add by hand" issue
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const FLAG_TITLE = "Sources to add by hand";

type Fetcher = typeof fetch;

export function client(repo: string, token: string, fetcher: Fetcher = fetch) {
  return async function api<T>(route: string, body?: unknown): Promise<T> {
    const res = await fetcher(`https://api.github.com/repos/${repo}/${route}`, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "content-type": "application/json",
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw new Error(`GitHub ${res.status} for ${route}`);
    return (await res.json()) as T;
  };
}

export async function openPr(api: ReturnType<typeof client>, owner: string, branch: string): Promise<boolean> {
  const pulls = await api<unknown[]>(`pulls?state=open&head=${encodeURIComponent(`${owner}:${branch}`)}`);
  return pulls.length > 0;
}

/** Comment on the open flag issue, or open one. Returns its number. */
export async function flag(api: ReturnType<typeof client>, body: string): Promise<number> {
  const open = await api<{ number: number; title: string; pull_request?: unknown }[]>("issues?state=open&per_page=100");
  const issue = open.find((i) => i.title === FLAG_TITLE && !i.pull_request);
  if (issue) {
    await api(`issues/${issue.number}/comments`, { body });
    return issue.number;
  }
  const created = await api<{ number: number }>("issues", { title: FLAG_TITLE, body });
  return created.number;
}

async function main() {
  const [cmd, arg] = process.argv.slice(2);
  const repo = process.env.GITHUB_REPOSITORY;
  const token = process.env.GITHUB_TOKEN;
  if (!repo || !token || !arg)
    throw new Error("usage: GITHUB_REPOSITORY=o/r GITHUB_TOKEN=… github.ts open-pr|flag <arg>");
  const api = client(repo, token);
  if (cmd === "open-pr") console.log(String(await openPr(api, repo.split("/")[0], arg)));
  else if (cmd === "flag") console.log(`flagged in issue #${await flag(api, readFileSync(arg, "utf8"))}`);
  else throw new Error(`unknown command ${cmd}`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]))
  main().catch((e) => {
    console.error((e as Error).message);
    process.exit(1);
  });
