// Archived copies of sources on the Internet Archive's Wayback Machine.
//
// News pages get edited, paywalled or deleted, and some sites (CSIS, the
// Pentagon) refuse GitHub's servers. Each report keeps a Wayback snapshot next
// to its original link, so every quote stays checkable: the quote check falls
// back to the snapshot when the original can't be fetched.
//
//   npm run archive-sources              archive every source that has no snapshot yet: reports,
//                                        and the perspective and losses pages' figures
//   npm run archive-sources -- --dry-run look up only, write nothing
import { readFileSync, readdirSync, writeFileSync, existsSync, appendFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { format, resolveConfig } from "prettier";

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

const UA = "Mozilla/5.0 (compatible; missile-tracker/0.1; +https://github.com/DarthPotato/missile-tracker) archiver";
const SNAPSHOT = /^https?:\/\/web\.archive\.org\/web\/(\d{14})(?:id_)?\/(.+)$/;

/** Normalise a snapshot address to https://web.archive.org/web/<14-digit timestamp>/<original>. */
export function canonicalSnapshot(url: string): string | undefined {
  const m = url.match(SNAPSHOT);
  return m ? `https://web.archive.org/web/${m[1]}/${m[2]}` : undefined;
}

/** The raw page as it was archived, without the Wayback toolbar or rewritten links. */
export function rawSnapshot(archiveUrl: string): string {
  const m = archiveUrl.match(SNAPSHOT);
  if (!m) throw new Error(`not a Wayback snapshot: ${archiveUrl}`);
  return `https://web.archive.org/web/${m[1]}id_/${m[2]}`;
}

/** An existing snapshot that loaded fine, closest to `published` (YYYY-MM-DD). */
export async function findSnapshot(
  url: string,
  published: string,
  fetcher: Fetcher = fetch,
): Promise<string | undefined> {
  const q = `https://archive.org/wayback/available?url=${encodeURIComponent(url)}&timestamp=${published.replace(/-/g, "")}`;
  const res = await fetcher(q, { headers: { "user-agent": UA } });
  if (!res.ok) throw new Error(`availability lookup: HTTP ${res.status}`);
  const json = (await res.json()) as {
    archived_snapshots?: { closest?: { available?: boolean; url?: string; status?: string } };
  };
  const c = json.archived_snapshots?.closest;
  if (!c?.available || !c.url || (c.status && c.status !== "200")) return undefined;
  return canonicalSnapshot(c.url);
}

/** Ask the Wayback Machine to save the page now; returns the new snapshot. */
export async function saveSnapshot(url: string, fetcher: Fetcher = fetch): Promise<string | undefined> {
  const res = await fetcher(`https://web.archive.org/save/${url}`, {
    headers: { "user-agent": UA },
    redirect: "follow",
  });
  if (!res.ok) throw new Error(`save: HTTP ${res.status}`);
  const loc = res.headers.get("content-location");
  return canonicalSnapshot(res.url) ?? (loc ? canonicalSnapshot(`https://web.archive.org${loc}`) : undefined);
}

/** An existing snapshot if there is one, else a fresh save. */
export async function archive(url: string, published: string, fetcher: Fetcher = fetch): Promise<string | undefined> {
  return (await findSnapshot(url, published, fetcher)) ?? (await saveSnapshot(url, fetcher));
}

/**
 * Every sourced figure in a JSON value that has no archived copy yet: objects with a
 * url, a published date and a quote (the perspective and losses pages' sources).
 */
export function unarchived(value: unknown, out: Record<string, unknown>[] = []): Record<string, unknown>[] {
  if (Array.isArray(value)) for (const v of value) unarchived(v, out);
  else if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    if (typeof o.url === "string" && typeof o.published === "string" && typeof o.quote === "string" && !o.archiveUrl)
      out.push(o);
    for (const v of Object.values(o)) unarchived(v, out);
  }
  return out;
}

/** Set archiveUrl right after url, keeping the other keys in order. */
export function setArchiveUrl(o: Record<string, unknown>, snap: string): void {
  const entries = Object.entries(o).filter(([k]) => k !== "archiveUrl");
  for (const k of Object.keys(o)) delete o[k];
  for (const [k, v] of entries) {
    o[k] = v;
    if (k === "url") o.archiveUrl = snap;
  }
}

async function main() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const dir = path.join(root, "data", "reports");
  const dryRun = process.argv.includes("--dry-run");
  const lines: string[] = [];
  let added = 0;

  // One lookup or save per address, however many figures cite it.
  const snaps = new Map<string, Promise<string | undefined>>();
  const snapshotFor = (url: string, published: string) => {
    if (!snaps.has(url))
      snaps.set(
        url,
        (async () => {
          try {
            return dryRun ? await findSnapshot(url, published) : await archive(url, published);
          } finally {
            // The Save Page Now API asks anonymous callers to keep it slow.
            await new Promise((r) => setTimeout(r, dryRun ? 500 : 6000));
          }
        })(),
      );
    return snaps.get(url)!;
  };
  // Format as the repo does, so the lint check stays green.
  const save = async (full: string, data: unknown) =>
    writeFileSync(
      full,
      await format(JSON.stringify(data, null, 2), { ...(await resolveConfig(full)), filepath: full }),
    );

  for (const file of readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()) {
    const full = path.join(dir, file);
    const report = JSON.parse(readFileSync(full, "utf8"));
    if (report.source.archiveUrl) continue;
    try {
      const snap = await snapshotFor(report.source.url, report.source.published);
      if (!snap) {
        lines.push(`- ${report.id}: no snapshot yet`);
        continue;
      }
      lines.push(`- ${report.id}: ${snap}`);
      if (!dryRun) {
        setArchiveUrl(report.source, snap);
        await save(full, report);
        added++;
      }
    } catch (e) {
      lines.push(`- ${report.id}: failed (${(e as Error).message})`);
    }
  }

  // The perspective and losses pages cite their own sources, figure by figure.
  for (const name of ["perspective.json", "drones.json"]) {
    const full = path.join(root, "data", name);
    if (!existsSync(full)) continue;
    const data = JSON.parse(readFileSync(full, "utf8"));
    let changed = 0;
    for (const figure of unarchived(data)) {
      const label = `${name}: ${figure.outlet ?? new URL(figure.url as string).hostname}, "${String(figure.title ?? "").slice(0, 60)}"`;
      try {
        const snap = await snapshotFor(figure.url as string, figure.published as string);
        if (!snap) {
          lines.push(`- ${label}: no snapshot yet`);
          continue;
        }
        lines.push(`- ${label}: ${snap}`);
        if (!dryRun) {
          setArchiveUrl(figure, snap);
          changed++;
        }
      } catch (e) {
        lines.push(`- ${label}: failed (${(e as Error).message})`);
      }
    }
    if (changed) {
      await save(full, data);
      added += changed;
    }
  }

  const summary = [`Archived ${added} source${added === 1 ? "" : "s"} on the Wayback Machine`, ...lines].join("\n");
  console.log(summary);
  // When run after the daily watch, add to its pull request summary.
  const out = path.join(root, "pipeline-out");
  if (!dryRun && added && existsSync(path.join(out, "summary.md"))) {
    appendFileSync(path.join(out, "summary.md"), `\n### Archived copies\n\n${lines.join("\n")}\n`);
    writeFileSync(path.join(out, "has-changes"), "true");
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((e) => {
    console.error(e);
    process.exit(1);
  });
}
