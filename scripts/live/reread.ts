// Re-read a short stretch of Telegram for munitions used, and nothing else: no
// intercepts, no shoot-down claims, no bookmarks. For hours the feed read before it
// knew how to log a weapon. Merging goes through the same rules as a normal run, so
// posts already logged add nothing and running it twice changes nothing.
import { mergeUsage, type UsageEntry } from "../../src/lib/usage.ts";
import type { Item } from "./extract.ts";
import { fetchChannel } from "./telegram.ts";
import { extractUsage, mentionsMunitionsFired } from "./usage.ts";

/** Long enough for a night, short enough that a typo can't start re-reading months. */
const MAX_HOURS = 48;
const BATCH = 15;

export interface Reread {
  entries: UsageEntry[];
  changed: boolean;
  lines: string[];
}

export async function readUsedBetween(
  channels: { handle: string; name: string; official: boolean }[],
  from: string,
  to: string,
  log: UsageEntry[],
  opts: { dryRun?: boolean; fetch?: typeof fetchChannel; extract?: typeof extractUsage } = {},
): Promise<Reread> {
  const start = Date.parse(from);
  const end = Date.parse(to);
  if (!(start < end)) throw new Error("A re-read needs a from time before its to time, like 2027-01-01T22:30Z");
  if (end - start > MAX_HOURS * 3_600_000) throw new Error(`A re-read covers at most ${MAX_HOURS} hours`);
  const fetchPosts = opts.fetch ?? fetchChannel;
  const extract = opts.extract ?? extractUsage;
  const lines: string[] = [];
  const items: Item[] = [];
  for (const ch of channels) {
    try {
      const posts = (await fetchPosts(ch.handle, 0, { since: new Date(start).toISOString() })).filter((p) => {
        const at = Date.parse(p.posted);
        return at >= start && at <= end;
      });
      const kept = posts.filter((p) => mentionsMunitionsFired(p.text));
      lines.push(`- Telegram ${ch.name}: ${posts.length} posts in the window, ${kept.length} naming a weapon used`);
      for (const p of kept)
        items.push({
          kind: "telegram",
          name: ch.name,
          url: p.url,
          posted: p.posted,
          official: ch.official,
          text: p.text,
        });
    } catch (e) {
      lines.push(`- Telegram ${ch.name}: failed (${(e as Error).message})`);
    }
  }
  const start0 = mergeUsage(log, []);
  let entries = start0;
  if (opts.dryRun) {
    lines.push(...items.map((it) => `  - would read ${it.url}`));
    return { entries: log, changed: false, lines };
  }
  for (let i = 0; i < items.length; i += BATCH) {
    try {
      const res = await extract(items.slice(i, i + BATCH));
      entries = mergeUsage(entries, res.entries);
      lines.push(...res.dropped.map((d) => `  - thrown out ${d.item}: ${d.reason}`));
    } catch (e) {
      lines.push(`- Batch ${i / BATCH + 1}: extraction failed (${(e as Error).message}); run it again`);
    }
  }
  const had = new Set(log.flatMap((e) => e.sources.map((s) => `${e.id} ${s.url}`)));
  const added = entries.flatMap((e) =>
    e.sources.filter((s) => !had.has(`${e.id} ${s.url}`)).map((s) => [e, s] as const),
  );
  lines.push(
    `- ${added.length} new reports logged`,
    ...added.map(
      ([e, s]) => `  - ${e.date} ${e.label}, ${e.firedBy}: ${s.count ?? s.amount ?? "no number"} (${s.url})`,
    ),
  );
  return { entries, changed: JSON.stringify(entries) !== JSON.stringify(start0), lines };
}
