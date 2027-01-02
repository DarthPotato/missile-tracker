// Live intercept feed. Several times a day: read the Telegram channels and news
// queries in data/live/sources.json, have Claude Haiku log intercept counts,
// throw out anything not quoted verbatim, merge into data/live/events.json.
// Posts that name a U.S. MQ-9 or MQ-1 also go through a second pass that logs
// shoot-down claims into data/live/drone-claims.json, and posts that name a
// missile or interceptor with a number, a Tomahawk fired or a very large bomb
// dropped go through a third that logs them into data/live/usage.json.
//
// Unlike the stockpile watch, this publishes without a review step: the site
// labels every figure as unverified and keeps it out of the vetted numbers.
//
//   npm run live-feed                 normal run (needs ANTHROPIC_API_KEY)
//   npm run live-feed -- --dry-run    fetch and filter only, no Claude calls, no writes
//   BACKFILL_DAYS=30 npm run live-feed  also re-read the last 30 days of every
//                                       Telegram channel (news feeds only go back a day or two)
//   BACKFILL_SCOPE=claims                with BACKFILL_DAYS, look only for U.S. drone and jet
//                                       shoot-down claims: no intercept extraction, so the
//                                       only model calls are for posts naming an MQ-9, MQ-1 or jet
//   BACKFILL_SCOPE=news                  with BACKFILL_DAYS, search the GDELT news archive back that far
//                                       for archiveQueries (Telegram gets a normal run)
//   BACKFILL_SCOPE=used BACKFILL_FROM=2027-01-01T22:30Z BACKFILL_TO=2027-01-02T00:20Z
//                                       re-read Telegram between two times for munitions used only:
//                                       writes usage.json and nothing else, and moves no bookmark
//   BACKFILL_CHANNELS=a,b                with BACKFILL_DAYS, re-read only these channel handles
//   BACKFILL_READ_MINUTES=180            with BACKFILL_DAYS, stop reading Telegram after this long
//                                       (shared out between the channels) and log what was read,
//                                       so a long backfill still reaches the model and gets saved
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { ROOT } from "../load-node.ts";
import { LiveFile, mergeEvents, mergeTotals } from "../../src/lib/live.ts";
import { parseRss, bingItem, isOldNews } from "../pipeline/feeds.ts";
import { fetchChannel, looksLikeIntercept, looksLikeTally, worthSending } from "./telegram.ts";
import { extractEvents, type Item } from "./extract.ts";
import { extractClaims, mentionsUsAircraft } from "./losses.ts";
import { archiveNews } from "./news-archive.ts";
import { DroneClaimsFile, isAdversaryClaim, mergeClaims } from "../../src/lib/drones.ts";
import { extractUsage, mentionsMunitionsFired } from "./usage.ts";
import { readUsedBetween } from "./reread.ts";
import { UsageFile, mergeUsage } from "../../src/lib/usage.ts";

const DIR = path.join(ROOT, "data", "live");
const EVENTS = path.join(DIR, "events.json");
const CLAIMS = path.join(DIR, "drone-claims.json");
const STATE = path.join(DIR, "state.json");
const USAGE = path.join(DIR, "usage.json");
const OUT = path.join(ROOT, "pipeline-out");
// The log keeps everything: it's the history. No rolling window.
const BATCH = 15;
const dryRun = process.argv.includes("--dry-run");
const backfillDays = Number(process.env.BACKFILL_DAYS || 0);
const claimsOnly = backfillDays > 0 && process.env.BACKFILL_SCOPE === "claims";
const newsOnly = backfillDays > 0 && process.env.BACKFILL_SCOPE === "news";
const backfillChannels = (process.env.BACKFILL_CHANNELS ?? "")
  .split(",")
  .map((h) => h.trim().toLowerCase())
  .filter(Boolean);
const readMinutes = Number(process.env.BACKFILL_READ_MINUTES || 180);

interface Sources {
  telegram: { handle: string; name: string; official: boolean; dronesOnly?: boolean; usedOnly?: boolean }[];
  newsQueries: string[];
  /** Searches for U.S. drone shoot-down claims; only headlines naming an MQ-9, MQ-1 or U.S. jet are kept. */
  droneQueries?: string[];
  /** Searches of the GDELT news archive, for a news backfill: launch counts governments gave. */
  archiveQueries?: string[];
  /** Searches for munitions fired (Tomahawks, interceptors); see mentionsMunitionsFired for what is kept. */
  usageQueries?: string[];
}
interface State {
  lastPost: Record<string, number>;
  seenNews: string[];
  /** Items whose batch failed last run and are being read again; a second failure gives up on them. */
  retry?: string[];
}

const read = <T>(file: string, fallback: T): T =>
  existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : fallback;

async function news(
  queries: string[],
  seen: Set<string>,
  keep: (text: string) => boolean = looksLikeIntercept,
): Promise<Item[]> {
  if (process.env.USE_BING_NEWS !== "1") return [];
  const out: Item[] = [];
  for (const q of queries) {
    try {
      const res = await fetch(`https://www.bing.com/news/search?q=${encodeURIComponent(q)}&format=rss`, {
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      for (const raw of parseRss(await res.text())) {
        const item = bingItem(raw);
        // Searches also turn up stories from months ago, whose totals would land on an old day.
        if (raw.pubDate && isOldNews(raw.pubDate)) continue;
        if (!item || seen.has(item.url) || out.some((o) => o.url === item.url)) continue;
        // Headline plus the feed's snippet: enough for a count, no page fetch needed.
        const text = [raw.title, raw.description?.replace(/<[^>]+>/g, " ")].filter(Boolean).join("\n");
        if (!keep(text)) continue;
        out.push({
          kind: "news",
          name: item.outlet,
          url: item.url,
          posted: raw.pubDate ? new Date(raw.pubDate).toISOString() : new Date().toISOString(),
          official: false,
          text,
        });
      }
    } catch (e) {
      console.warn(`news "${q}": ${(e as Error).message}`);
    }
  }
  return out;
}

/** Log munitions used in posts between two times, touching usage.json only. Safe to run twice. */
async function rereadUsed(sources: Sources) {
  const from = process.env.BACKFILL_FROM ?? "";
  const to = process.env.BACKFILL_TO ?? "";
  const only = sources.telegram.filter(
    (c) => !backfillChannels.length || backfillChannels.includes(c.handle.toLowerCase()),
  );
  const before = UsageFile.parse(read(USAGE, { updated: null, entries: [] })).entries;
  const out = await readUsedBetween(only, from, to, before, { dryRun });
  if (!dryRun && out.changed)
    writeFileSync(
      USAGE,
      JSON.stringify(UsageFile.parse({ updated: new Date().toISOString(), entries: out.entries }), null, 2) + "\n",
    );
  mkdirSync(OUT, { recursive: true });
  const summary = [`Re-read for munitions used, ${from} to ${to}`, "", ...out.lines].join("\n");
  writeFileSync(path.join(OUT, "live-summary.md"), summary + "\n");
  console.log(summary);
}

async function main() {
  if (!dryRun && !process.env.ANTHROPIC_API_KEY) {
    console.error("ANTHROPIC_API_KEY is not set.");
    process.exit(1);
  }
  const sources = read<Sources>(path.join(DIR, "sources.json"), { telegram: [], newsQueries: [] });
  if (process.env.BACKFILL_SCOPE === "used") return rereadUsed(sources);
  const state = read<State>(STATE, { lastPost: {}, seenNews: [] });
  const log = LiveFile.parse(read(EVENTS, { updated: null, events: [] }));
  const claimLog = DroneClaimsFile.parse(read(CLAIMS, { updated: null, claims: [] }));
  const droneItems: Item[] = [];
  const usageLog = UsageFile.parse(read(USAGE, { updated: null, entries: [] }));
  const usageItems: Item[] = [];
  const lines: string[] = [];

  const items: Item[] = [];
  const newLast: Record<string, number> = { ...state.lastPost };
  const since = backfillDays > 0 ? new Date(Date.now() - backfillDays * 86_400_000).toISOString() : undefined;
  if (since)
    lines.push(
      newsOnly
        ? `- Backfill: searching the news archive back to ${since.slice(0, 10)}`
        : `- Backfill: re-reading Telegram back to ${since.slice(0, 10)}${claimsOnly ? ", for shoot-down claims only" : ""}`,
    );
  // A backfill can be told to re-read only some channels; the rest get a normal run.
  const channels = sources.telegram;
  const backfilling = (h: string) =>
    since !== undefined && !newsOnly && (!backfillChannels.length || backfillChannels.includes(h.toLowerCase()));
  if (since && backfillChannels.length) {
    const unknown = backfillChannels.filter((h) => !channels.some((c) => c.handle.toLowerCase() === h));
    if (unknown.length) lines.push(`- Backfill: no channel called ${unknown.join(", ")} in sources.json`);
  }
  // Busy channels post hundreds of times a day, and paging back months can take hours. Share a
  // reading budget between the channels being backfilled, so the run still gets to the model and saves.
  const readUntil = Date.now() + readMinutes * 60_000;
  let toBackfill = channels.filter((c) => backfilling(c.handle)).length;
  for (const ch of channels) {
    try {
      const back = backfilling(ch.handle);
      const deadline = back ? Date.now() + (readUntil - Date.now()) / Math.max(1, toBackfill) : undefined;
      if (back) toBackfill--;
      const posts = back
        ? await fetchChannel(ch.handle, 0, {
            since,
            deadline,
            onProgress: (pages, oldest) => console.log(`${ch.handle}: ${pages} pages, back to ${oldest.slice(0, 10)}`),
          })
        : await fetchChannel(ch.handle, state.lastPost[ch.handle] ?? 0, {
            onGap: (oldest) =>
              lines.push(
                `- Telegram ${ch.name}: more new posts than one run reads; posts between ${state.lastPost[ch.handle]} and ${oldest} were skipped`,
              ),
          });
      if (back) {
        const reached = posts[0]?.posted.slice(0, 10);
        const short = reached !== undefined && reached > since!.slice(0, 10);
        console.log(`${ch.handle}: ${posts.length} posts back to ${reached ?? "none"}`);
        if (short && deadline !== undefined && Date.now() >= deadline)
          lines.push(`- Telegram ${ch.name}: ran out of reading time, got back to ${reached}`);
      }
      // A drones-only channel feeds the Reaper claim log and nothing else, so its
      // posts never reach the intercept extractor.
      // A claims-only backfill sends nothing to the intercept extractor, and leaves an
      // intercept channel's bookmark alone so the next normal run still reads its new posts.
      const claimsOnlyHere = claimsOnly && back;
      // A used-only channel feeds the munitions log and nothing else.
      const kept =
        ch.dronesOnly || ch.usedOnly || claimsOnlyHere ? [] : posts.filter((p) => worthSending(p.text, ch.official));
      if (posts.length && (ch.dronesOnly || ch.usedOnly || !claimsOnlyHere))
        newLast[ch.handle] = Math.max(newLast[ch.handle] ?? 0, posts.at(-1)!.id);
      const aboutDrones = ch.usedOnly ? [] : posts.filter((p) => mentionsUsAircraft(p.text));
      for (const p of aboutDrones)
        droneItems.push({
          kind: "telegram",
          name: ch.name,
          url: p.url,
          posted: p.posted,
          official: ch.official,
          text: p.text,
          video: p.video,
        });
      // A claims-only backfill looks for nothing else.
      if (!claimsOnlyHere)
        for (const p of posts.filter((p) => mentionsMunitionsFired(p.text)))
          usageItems.push({
            kind: "telegram",
            name: ch.name,
            url: p.url,
            posted: p.posted,
            official: ch.official,
            text: p.text,
          });
      for (const p of kept)
        items.push({
          kind: "telegram",
          name: ch.name,
          url: p.url,
          posted: p.posted,
          official: ch.official,
          text: p.text,
        });
      const tallies = kept.filter((p) => looksLikeTally(p.text)).length;
      lines.push(
        ch.usedOnly
          ? `- Telegram ${ch.name}: ${posts.length} new posts (read for missiles and big bombs used only)`
          : ch.dronesOnly
            ? `- Telegram ${ch.name}: ${posts.length} new posts (read for drone claims only)`
            : ch.official
              ? `- Telegram ${ch.name}: ${posts.length} new posts, ${kept.length} giving a number shot down (sent)`
              : `- Telegram ${ch.name}: ${posts.length} new posts, ${kept.length} about intercepts, ${tallies} giving a number shot down`,
        ...(posts.some((p) => p.reply) ? [`  - ${posts.filter((p) => p.reply).length} of them replies`] : []),
        ...(aboutDrones.length ? [`  - ${aboutDrones.length} naming an MQ-9, MQ-1 or U.S. jet`] : []),
      );
    } catch (e) {
      lines.push(`- Telegram ${ch.name}: failed (${(e as Error).message})`);
    }
  }
  const seenNews = new Set(state.seenNews);
  const newsItems = claimsOnly ? [] : await news(sources.newsQueries, seenNews);
  items.push(...newsItems);
  if (!claimsOnly) lines.push(`- News: ${newsItems.length} new headlines about intercepts`);
  const droneNews = (await news(sources.droneQueries ?? [], seenNews, mentionsUsAircraft)).filter(
    (d) => !newsItems.some((n) => n.url === d.url),
  );
  // Intercept headlines that name a Reaper count too.
  droneItems.push(...droneNews, ...newsItems.filter((n) => mentionsUsAircraft(n.text)));
  lines.push(`- News: ${droneNews.length} new headlines naming an MQ-9, MQ-1 or U.S. jet`);
  const usageNews = claimsOnly
    ? []
    : (await news(sources.usageQueries ?? [], seenNews, mentionsMunitionsFired)).filter(
        (u) => !newsItems.some((n) => n.url === u.url) && !droneNews.some((d) => d.url === u.url),
      );
  // Headlines already fetched for intercepts or drones that name munitions fired too.
  usageItems.push(...usageNews, ...[...newsItems, ...droneNews].filter((n) => mentionsMunitionsFired(n.text)));
  if (!claimsOnly) lines.push(`- News: ${usageNews.length} new headlines naming missiles or interceptors fired`);
  const archived: Item[] = [];
  if (newsOnly && since) {
    const known = new Set([...seenNews, ...items.map((i) => i.url), ...droneNews.map((d) => d.url)]);
    const got = await archiveNews(sources.archiveQueries ?? sources.newsQueries, since, known, console.log, {
      budgetMinutes: Number(process.env.ARCHIVE_MINUTES || 120),
    });
    archived.push(...got.items);
    items.push(...got.items);
    droneItems.push(...got.items.filter((n) => mentionsUsAircraft(n.text)));
    lines.push(
      `- News archive: ${got.items.length} past headlines about intercepts${got.failed ? `, ${got.failed} searches failed` : ""}${got.skipped ? `, ${got.skipped} skipped for time` : ""}`,
    );
  }

  if (dryRun) {
    console.log(lines.join("\n"));
    for (const it of items)
      console.log(`  ${it.kind} ${it.name} ${it.posted} ${it.text.slice(0, 100).replace(/\n/g, " ")}`);
    for (const it of usageItems)
      console.log(`  munitions ${it.kind} ${it.name} ${it.posted} ${it.text.slice(0, 100).replace(/\n/g, " ")}`);
    for (const it of droneItems)
      console.log(`  drone ${it.kind} ${it.name} ${it.posted} ${it.text.slice(0, 100).replace(/\n/g, " ")}`);
    return;
  }

  let added = 0;
  const dropped: string[] = [];
  // Items in a batch the model call failed on; they are read again next run.
  const failed = new Set<string>();
  const cited = new Set<string>();
  // Merging the log with nothing applies the current rules to what is already there.
  let events = mergeEvents(log.events, []);
  let runningTotals = log.totals;
  for (let i = 0; i < items.length; i += BATCH) {
    const batch = items.slice(i, i + BATCH);
    try {
      const res = await extractEvents(batch);
      for (const e of [...res.events, ...res.totals]) for (const s of e.sources) cited.add(s.url);
      const before = events.length;
      events = mergeEvents(events, res.events);
      runningTotals = mergeTotals(runningTotals, res.totals);
      added += res.events.length;
      lines.push(
        `- Batch ${i / BATCH + 1}: ${res.events.length} events (${events.length - before} new, rest merged as extra sources)${res.totals.length ? `, ${res.totals.length} running ${res.totals.length === 1 ? "total" : "totals"}` : ""}`,
      );
      dropped.push(...res.dropped.map((d) => `  - ${d.item}: ${d.reason}`));
    } catch (e) {
      lines.push(`- Batch ${i / BATCH + 1}: extraction failed (${(e as Error).message})`);
      for (const it of batch) failed.add(it.url);
    }
  }

  // Official posts that state a number shot down should always become an event.
  // List the ones that didn't, so a miss shows up in the run summary.
  const missed = items.filter((it) => it.official && looksLikeTally(it.text) && !cited.has(it.url));
  const bySource = new Map<string, number>();
  for (const it of items) if (cited.has(it.url)) bySource.set(it.name, (bySource.get(it.name) ?? 0) + 1);
  lines.push(
    `- Items that produced events: ${[...bySource].map(([n, c]) => `${n} ${c}`).join(", ") || "none"}`,
    ...(missed.length
      ? [
          `- Official posts giving a number that produced no event (${missed.length}):`,
          ...missed.map((m) => `  - ${m.url}`),
        ]
      : []),
  );
  // Tidy the log as it's read: drop U.S. and press reports, join a claim logged on two days.
  let claims = mergeClaims([], claimLog.claims.filter(isAdversaryClaim));
  let claimed = 0;
  for (let i = 0; i < droneItems.length; i += BATCH) {
    const batch = droneItems.slice(i, i + BATCH);
    try {
      const res = await extractClaims(batch);
      const before = claims.length;
      claims = mergeClaims(claims, res.claims);
      claimed += res.claims.length;
      lines.push(
        `- Drone batch ${i / BATCH + 1}: ${res.claims.length} shoot-down claims (${claims.length - before} new, rest merged as extra sources)`,
      );
      dropped.push(...res.dropped.map((d) => `  - ${d.item}: ${d.reason}`));
    } catch (e) {
      lines.push(`- Drone batch ${i / BATCH + 1}: extraction failed (${(e as Error).message})`);
      for (const it of batch) failed.add(it.url);
    }
  }
  if (droneItems.length || !claimLog.updated || claims.length !== claimLog.claims.length)
    writeFileSync(
      CLAIMS,
      JSON.stringify(DroneClaimsFile.parse({ updated: new Date().toISOString(), claims }), null, 2) + "\n",
    );

  let usage = mergeUsage(usageLog.entries, []);
  let used = 0;
  for (let i = 0; i < usageItems.length; i += BATCH) {
    const batch = usageItems.slice(i, i + BATCH);
    try {
      const res = await extractUsage(batch);
      const before = usage.length;
      usage = mergeUsage(usage, res.entries);
      used += res.entries.length;
      lines.push(
        `- Munitions batch ${i / BATCH + 1}: ${res.entries.length} counts of missiles fired (${usage.length - before} new, rest merged as extra sources)`,
      );
      dropped.push(...res.dropped.map((d) => `  - ${d.item}: ${d.reason}`));
    } catch (e) {
      lines.push(`- Munitions batch ${i / BATCH + 1}: extraction failed (${(e as Error).message})`);
      for (const it of batch) failed.add(it.url);
    }
  }
  if (usageItems.length || !usageLog.updated)
    writeFileSync(
      USAGE,
      JSON.stringify(UsageFile.parse({ updated: new Date().toISOString(), entries: usage }), null, 2) + "\n",
    );

  writeFileSync(
    EVENTS,
    JSON.stringify(LiveFile.parse({ updated: new Date().toISOString(), events, totals: runningTotals }), null, 2) +
      "\n",
  );
  // Hold each channel's bookmark just before its oldest post in a failed batch, and leave
  // failed headlines unseen, so the next run sends them again (events already logged merge).
  // Each item gets one retry, so a post that always breaks its batch can't stall a channel.
  // A backfill only reports its failures: rewinding would re-read weeks on the next run.
  const triedBefore = new Set(state.retry ?? []);
  const retry = [...failed].filter((u) => !triedBefore.has(u));
  for (const url of retry) {
    const m = url.match(/^https:\/\/t\.me\/([^/]+)\/(\d+)$/);
    if (!m || newLast[m[1]] === undefined || backfilling(m[1])) continue;
    newLast[m[1]] = Math.min(newLast[m[1]], Math.max(state.lastPost[m[1]] ?? 0, Number(m[2]) - 1));
  }
  if (failed.size)
    lines.push(
      `- Failed batches: ${retry.length} items will be read again next run${failed.size > retry.length ? `, ${failed.size - retry.length} given up on after a second failure` : ""}`,
    );
  for (const it of [...newsItems, ...droneNews, ...usageNews, ...archived])
    if (!retry.includes(it.url)) seenNews.add(it.url);
  writeFileSync(
    STATE,
    JSON.stringify({ lastPost: newLast, seenNews: [...seenNews].slice(-500), retry }, null, 2) + "\n",
  );

  mkdirSync(OUT, { recursive: true });
  const summary = [
    `Live feed run ${new Date().toISOString()}: ${added} events logged, ${claimed} drone shoot-down claims, ${used} counts of missiles fired`,
    "",
    ...lines,
    ...(dropped.length ? ["", "Thrown out:", ...dropped] : []),
  ].join("\n");
  writeFileSync(path.join(OUT, "live-summary.md"), summary + "\n");
  console.log(summary);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
