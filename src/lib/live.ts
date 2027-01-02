// The live intercept log: drones and missiles reported shot down, pulled from
// public Telegram channels and news headlines several times a day.
//
// This is deliberately kept apart from the vetted data in data/reports/:
//  - it is published without a human review step, so it can stay current;
//  - most of it is unverified (Telegram posts, early news), and the site says so
//    on every figure;
//  - nothing here feeds the stockpile headlines or the rebuild model.
//
// What it does share with the vetted data: every figure carries the verbatim
// text it came from, and the pipeline throws out any figure whose quote isn't
// in the post word for word.
import { z } from "zod";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "expected YYYY-MM-DD");

/** Iran-related theaters first: they're what the stockpile figures are about. */
export const THEATERS = ["gulf", "israel", "red-sea", "ukraine", "other"] as const;
export const Theater = z.enum(THEATERS);
export type Theater = z.infer<typeof Theater>;

export const THEATER_LABEL: Record<Theater, string> = {
  gulf: "Persian Gulf",
  israel: "Israel",
  "red-sea": "Red Sea",
  ukraine: "Ukraine",
  other: "Elsewhere",
};

/** The theaters that draw on the same U.S. interceptor stocks the site tracks. */
export const IRAN_THEATERS: readonly Theater[] = ["gulf", "israel", "red-sea"];

export const Threat = z.enum(["drone", "cruise", "ballistic", "mixed", "unknown"]);
export type Threat = z.infer<typeof Threat>;

export const THREAT_LABEL: Record<Threat, string> = {
  drone: "drones",
  cruise: "cruise missiles",
  ballistic: "ballistic missiles",
  mixed: "drones and missiles",
  unknown: "aerial targets",
};

export const LiveSource = z
  .object({
    kind: z.enum(["telegram", "news"]),
    /** Channel or outlet name as shown to readers. */
    name: z.string().min(2),
    url: z.url(),
    /** When the post or story went up (ISO timestamp or date). */
    posted: z.string().min(10),
    /** The channel speaks for the force doing the intercepting (e.g. Ukraine's Air Force). */
    official: z.boolean(),
    launched: z.number().int().nonnegative().nullable(),
    intercepted: z.number().int().nonnegative().nullable(),
    /** Who the post says the numbers come from ("UAE Ministry of Defence"), when it isn't the channel's own count. */
    countFrom: z.string().min(2).max(80).optional(),
    /** Verbatim from the post or headline; checked by the pipeline. */
    quote: z.string().min(8),
  })
  .strict();
export type LiveSource = z.infer<typeof LiveSource>;

export const LiveEvent = z
  .object({
    id: z.string().regex(/^[a-z0-9-]+$/),
    /** The day the attack happened (local), not when it was posted. */
    date: isoDate,
    theater: Theater,
    /** Who did the intercepting: "United States", "Bahrain", "Ukraine". */
    defender: z.string().min(2),
    threat: Threat,
    /** Interceptor systems the sources name ("Patriot", "SM-6"). */
    systems: z.array(z.string()),
    /** Sources say U.S. forces or U.S.-made interceptors were involved. */
    usInvolved: z.boolean(),
    sources: z.array(LiveSource).min(1),
  })
  .strict();
export type LiveEvent = z.infer<typeof LiveEvent>;

/**
 * A government's count since some point ("since the war began"), as of one day.
 * Kept apart from the daily events: adding it to them would count every earlier day again.
 */
export const RunningTotal = z
  .object({
    id: z.string().regex(/^[a-z0-9-]+$/),
    /** The day the total is as of. */
    asOf: isoDate,
    theater: Theater,
    defender: z.string().min(2),
    threat: Threat,
    /** What the total counts from, as it follows "since": "the war began", "March 1". */
    since: z.string().min(2).max(60),
    sources: z.array(LiveSource).min(1),
  })
  .strict();
export type RunningTotal = z.infer<typeof RunningTotal>;

export const LiveFile = z
  .object({
    /** ISO timestamp of the last successful pipeline run, null before the first. */
    updated: z.string().nullable(),
    events: z.array(LiveEvent),
    totals: z.array(RunningTotal).default([]),
  })
  .strict();
export type LiveFile = z.infer<typeof LiveFile>;

/** Ties events reported by different channels together. */
export function eventKey(e: Pick<LiveEvent, "date" | "theater" | "defender" | "threat">): string {
  return [e.date, e.theater, e.defender.toLowerCase().replace(/[^a-z]+/g, "-"), e.threat].join("|");
}

/** Other names the sources use for a country, and the one the log keeps. */
const DEFENDER_NAMES: [RegExp, string][] = [
  [/^(the )?(united arab emirates|emirates|emirati( air defen[cs]es?)?|uae( air defen[cs]es?)?)$/i, "UAE"],
  [/^(the )?(kingdom of saudi arabia|ksa|saudi)$/i, "Saudi Arabia"],
  [/^(the )?(u\.?s\.?a?\.?|united states of america|america|us military|u\.s\. military)$/i, "United States"],
  [/^(the )?(state of )?kuwait$/i, "Kuwait"],
  [/^(the )?(state of )?qatar$/i, "Qatar"],
  [/^(the )?(kingdom of )?bahrain$/i, "Bahrain"],
  [/^(the )?israel(i military| defense forces|i air force)?$|^idf$/i, "Israel"],
];

/** One name per country, so reports from outlets that name it differently merge. */
export function defenderName(name: string): string {
  const n = name.trim();
  return DEFENDER_NAMES.find(([re]) => re.test(n))?.[1] ?? n;
}

/** An event's id, from its key: "2026-03-21-gulf-uae-ballistic". */
export function eventId(e: Pick<LiveEvent, "date" | "theater" | "defender" | "threat">): string {
  return eventKey(e)
    .replace(/\|/g, "-")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

const KYIV = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Kyiv",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  hourCycle: "h23",
});

/**
 * The night an official Ukrainian morning post reports on. Ukraine's Air Force
 * posts the overnight tally around 08:00 Kyiv time, covering the night that began
 * the evening before, so a post before noon belongs to the previous day. Left to
 * the model, the same post sometimes landed on the night's date and sometimes on
 * the posting date, so one night showed up on two days. Later posts (evening
 * reports on a daytime wave, a late morning summary) keep the date they were given.
 */
export function nightOf(s: LiveSource): string | undefined {
  if (!s.official || s.kind !== "telegram" || s.posted.length <= 10) return undefined;
  const t = new Date(s.posted);
  if (Number.isNaN(t.getTime())) return undefined;
  const part = Object.fromEntries(KYIV.formatToParts(t).map((p) => [p.type, p.value]));
  if (Number(part.hour) >= 12) return undefined;
  const day = new Date(Date.UTC(Number(part.year), Number(part.month) - 1, Number(part.day) - 1));
  return day.toISOString().slice(0, 10);
}

/** Ukraine events split so each official morning post sits on the night it reports. */
function onItsNight(e: LiveEvent): LiveEvent[] {
  if (e.theater !== "ukraine") return [e];
  const byDate = new Map<string, LiveSource[]>();
  for (const s of e.sources) {
    const date = nightOf(s) ?? e.date;
    byDate.set(date, [...(byDate.get(date) ?? []), s]);
  }
  if (byDate.size === 1 && byDate.has(e.date)) return [e];
  return [...byDate].map(([date, sources]) => ({ ...e, date, id: eventId({ ...e, date }), sources }));
}

/** Merge new events into the log: same day, theater, defender and threat = same event, more sources. */
export function mergeEvents(existing: LiveEvent[], incoming: LiveEvent[]): LiveEvent[] {
  const byKey = new Map<string, LiveEvent>();
  // Existing entries go through the same merge, so a country logged under an older name
  // joins up and a Ukrainian morning post logged on the wrong day moves to its night.
  for (const e of [...existing, ...incoming].map(renamed).flatMap(onItsNight)) {
    const k = eventKey(e);
    const cur = byKey.get(k);
    if (!cur) {
      byKey.set(k, e);
      continue;
    }
    for (const s of e.sources) if (!cur.sources.some((x) => x.url === s.url)) cur.sources.push(s);
    cur.systems = [...new Set([...cur.systems, ...e.systems])];
    cur.usInvolved ||= e.usInvolved;
  }
  return attacksOnce(withoutRepeats([...byKey.values()]).filter((e) => e.sources.length > 0))
    .map((e) => ({ ...e, sources: e.sources.filter((s) => !atSea(s)) }))
    .filter((e) => e.sources.length > 0)
    .sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
}

/** Sea drones and boats: stopped on the water, not shot down in the air, so not an intercept. */
const SEA =
  /\b(sea|naval|surface|maritime) drones?\b|\bdrone boats?\b|\b(uncrewed|unmanned|explosive)[\w\s-]{0,12}\b(vessels?|boats?|craft)\b|\bUSVs?\b/i;
export function atSea(s: LiveSource): boolean {
  return SEA.test(s.quote);
}

/**
 * One story counted once. A news story read again weeks later (or dated
 * differently by two searches) used to land on a second day for the same
 * country and threat, adding its numbers twice. Keep it on the earliest day.
 */
function withoutRepeats(events: LiveEvent[]): LiveEvent[] {
  const first = new Map<string, string>();
  for (const e of events)
    for (const s of e.sources) {
      const k = [s.url, e.theater, e.defender, e.threat].join("|");
      const d = first.get(k);
      if (!d || e.date < d) first.set(k, e.date);
    }
  return events.map((e) => ({
    ...e,
    sources: e.sources.filter((s) => first.get([s.url, e.theater, e.defender, e.threat].join("|")) === e.date),
  }));
}

/** The Saudi-led coalition's shoot-downs over Saudi Arabia are the ones Saudi Arabia reports. */
const force = (e: LiveEvent) => (e.defender === "Saudi-led coalition" ? "Saudi Arabia" : e.defender);
const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / 86_400_000;
const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];

/** A quote that names the weekday of `date`: "said on Saturday it intercepted five ballistic missiles". */
const namesDay = (e: LiveEvent, date: string) => {
  const day = new RegExp(`\\b${WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()]}\\b`, "i");
  return e.sources.some((s) => day.test(s.quote));
};

/**
 * Whether two entries are one attack that outlets worded or dated differently. They must
 * give the same count, and either:
 *  - share a day, with one naming the missile type and the other only "missiles", or one
 *    crediting Saudi Arabia and the other the Saudi-led coalition; or
 *  - sit one day apart. An attack after midnight in the Gulf is still the day before in
 *    UTC and in the U.S., so one attack gets both dates. A count of one is too common to
 *    go by, so those stay apart, as do entries whose quotes each name their own weekday.
 * Official channels are left alone: each of their posts is its own wave.
 */
function sameAttack(a: LiveEvent, b: LiveEvent): boolean {
  if (a.theater === "ukraine" || a.theater !== b.theater || force(a) !== force(b)) return false;
  if ([...a.sources, ...b.sources].some((s) => s.official)) return false;
  const counts = new Set(a.sources.flatMap((s) => s.intercepted ?? []));
  const shared = b.sources.flatMap((s) => s.intercepted ?? []).filter((n) => n > 0 && counts.has(n));
  if (!shared.length) return false;
  const missiles = [a.threat, b.threat].every((t) => t === "unknown" || t === "ballistic" || t === "cruise");
  if (a.threat !== b.threat && !(missiles && (a.threat === "unknown" || b.threat === "unknown"))) return false;
  const apart = Math.abs(dayNumber(a.date) - dayNumber(b.date));
  if (apart === 0) return true;
  return (
    apart === 1 && a.threat === b.threat && Math.max(...shared) > 1 && !(namesDay(a, a.date) && namesDay(b, b.date))
  );
}

/** One attack counted once: entries for the same attack become one, with every source kept. */
function attacksOnce(events: LiveEvent[]): LiveEvent[] {
  const out: LiveEvent[] = [];
  for (const e0 of [...events].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))) {
    let e = e0;
    for (let i = out.findIndex((x) => sameAttack(x, e)); i >= 0; i = out.findIndex((x) => sameAttack(x, e))) {
      const [x] = out.splice(i, 1);
      const [first, last] = x.date <= e.date ? [x, e] : [e, x];
      // The day a quote names wins; otherwise the earlier one, as for a story read twice.
      const date = [x, e].some((y) => namesDay(y, last.date)) ? last.date : first.date;
      const defender = x.defender === e.defender ? x.defender : force(x);
      const threat = x.threat === "unknown" ? e.threat : x.threat;
      const known = new Set(x.sources.map((s) => s.url));
      e = {
        ...x,
        id: eventId({ date, theater: x.theater, defender, threat }),
        date,
        defender,
        threat,
        systems: [...new Set([...x.systems, ...e.systems])],
        usInvolved: x.usInvolved || e.usInvolved,
        sources: [...x.sources, ...e.sources.filter((s) => !known.has(s.url))],
      };
    }
    out.push(e);
  }
  return out;
}

/** Ties running totals reported by different outlets together. */
export function totalKey(t: Pick<RunningTotal, "asOf" | "theater" | "defender" | "threat">): string {
  return eventKey({ date: t.asOf, theater: t.theater, defender: t.defender, threat: t.threat });
}

/** Merge new running totals into the list: same day, theater, defender and threat = same total, more sources. */
export function mergeTotals(existing: RunningTotal[], incoming: RunningTotal[]): RunningTotal[] {
  const byKey = new Map<string, RunningTotal>();
  for (const t0 of [...existing, ...incoming]) {
    const defender = defenderName(t0.defender);
    const t = { ...structuredClone(t0), defender };
    if (defender !== t0.defender) t.id = `total-${eventId({ ...t, date: t.asOf })}`;
    const cur = byKey.get(totalKey(t));
    if (!cur) byKey.set(totalKey(t), t);
    else for (const s of t.sources) if (!cur.sources.some((x) => x.url === s.url)) cur.sources.push(s);
  }
  return [...byKey.values()].sort((a, b) => b.asOf.localeCompare(a.asOf) || a.id.localeCompare(b.id));
}

/**
 * A running total's count across its sources: official channels first, else the range
 * the sources give. Never summed, since each source states the whole total.
 */
export function totalCount(t: RunningTotal, field: "launched" | "intercepted"): CountRange | undefined {
  const official = t.sources.filter((s) => s.official && s[field] !== null);
  const vals = (official.length ? official : t.sources).flatMap((s) => (s[field] === null ? [] : [s[field]]));
  return vals.length ? { low: Math.min(...vals), high: Math.max(...vals) } : undefined;
}

/** The newest running total for each defender and threat in these theaters, newest first. */
export function latestTotals(list: RunningTotal[], theaters?: readonly Theater[]): RunningTotal[] {
  const seen = new Set<string>();
  return [...list]
    .sort((a, b) => b.asOf.localeCompare(a.asOf))
    .filter((t) => {
      if (theaters && !theaters.includes(t.theater)) return false;
      const k = `${t.defender.toLowerCase()}|${t.threat}`;
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
}

/** Who a running total comes from: the defender for an official channel, else who the report credits. */
export function whoseTotal(t: RunningTotal): string {
  if (t.sources.some((s) => s.official)) return withThe(t.defender);
  return joinAnd([...new Set(t.sources.map((s) => withThe(s.countFrom ?? s.name)))]);
}

/** A copy of the event under the log's name for its country, with its id to match. */
function renamed(e: LiveEvent): LiveEvent {
  const defender = defenderName(e.defender);
  const copy = structuredClone(e);
  if (defender !== e.defender) Object.assign(copy, { defender, id: eventId({ ...e, defender }) });
  return copy;
}

export interface CountRange {
  low: number;
  high: number;
}

/**
 * An event's count across its sources. Official channels win when they give a
 * number; otherwise the range of what the sources say.
 *
 * An official channel posts each wave once, so its separate posts on one event
 * add up: Ukraine's Air Force reports a daytime attack in the evening and the
 * overnight one the next morning, and both can carry the same date. Different
 * channels reporting the same attack are compared as a range instead.
 */
export function eventCount(e: LiveEvent, field: "launched" | "intercepted"): CountRange | undefined {
  const official = e.sources.filter((s) => s.official);
  if (official.some((s) => s[field] !== null)) {
    const byChannel = new Map<string, LiveSource[]>();
    for (const s of official) byChannel.set(s.name, [...(byChannel.get(s.name) ?? []), s]);
    // A channel whose posts don't all give the figure would add up to too little; leave it out.
    const sums = [...byChannel.values()]
      .filter((posts) => posts.every((s) => s[field] !== null))
      .map((posts) => posts.reduce((n, s) => n + s[field]!, 0));
    return sums.length ? { low: Math.min(...sums), high: Math.max(...sums) } : undefined;
  }
  const vals = e.sources.flatMap((s) => (s[field] === null ? [] : [s[field]]));
  return vals.length ? { low: Math.min(...vals), high: Math.max(...vals) } : undefined;
}

export type Reliability = "official" | "corroborated" | "single";

/** How much to trust an event: an official channel, two or more independent sources, or one unverified source. */
export function reliability(e: LiveEvent): Reliability {
  if (e.sources.some((s) => s.official)) return "official";
  return new Set(e.sources.map((s) => s.name)).size > 1 ? "corroborated" : "single";
}

export const RELIABILITY_LABEL: Record<Reliability, string> = {
  official: "Official channel",
  corroborated: "Multiple sources",
  single: "Single source",
};

/** Totals over events, as low/high so disagreement between sources carries through. */
export function totals(events: LiveEvent[]): { intercepted: CountRange; launched: CountRange; events: number } {
  const sum = (field: "launched" | "intercepted") =>
    events.reduce(
      (acc, e) => {
        const c = eventCount(e, field);
        return c ? { low: acc.low + c.low, high: acc.high + c.high } : acc;
      },
      { low: 0, high: 0 },
    );
  return { intercepted: sum("intercepted"), launched: sum("launched"), events: events.length };
}

/** Events on or after `since` (YYYY-MM-DD) in the given theaters. */
export function filterEvents(events: LiveEvent[], since: string, theaters?: readonly Theater[]): LiveEvent[] {
  return events.filter((e) => e.date >= since && (!theaters || theaters.includes(e.theater)));
}

/** Intercepted per day, split by threat, for the last `days` days ending `today`. */
export function dailySeries(
  events: LiveEvent[],
  today: string,
  days: number,
): { date: string; byThreat: Partial<Record<Threat, number>>; total: number }[] {
  const out: { date: string; byThreat: Partial<Record<Threat, number>>; total: number }[] = [];
  const end = Date.parse(`${today}T00:00:00Z`);
  for (let i = days - 1; i >= 0; i--) {
    const date = new Date(end - i * 86_400_000).toISOString().slice(0, 10);
    const byThreat: Partial<Record<Threat, number>> = {};
    let total = 0;
    for (const e of events) {
      if (e.date !== date) continue;
      const c = eventCount(e, "intercepted");
      if (!c) continue;
      // Plot the conservative end; the list shows the full range.
      byThreat[e.threat] = (byThreat[e.threat] ?? 0) + c.low;
      total += c.low;
    }
    out.push({ date, byThreat, total });
  }
  return out;
}

export function daysAgo(today: string, n: number): string {
  return new Date(Date.parse(`${today}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
}

/** "Israel", "the UAE", "the United States": a country as it reads after "per". */
export function withThe(name: string): string {
  return /^(united|uae|us\b|u\.s\.|philippines|netherlands)/i.test(name) ? `the ${name}` : name;
}

/** "a", "a and b", "a, b and c". */
function joinAnd(names: string[]): string {
  return names.length < 2 ? (names[0] ?? "") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
}

/**
 * Who the launch counts in these events come from, most first. A count an official
 * channel gave is that government's own figure, so it's put down to the defender;
 * otherwise to whoever the report says gave it, or the outlet or channel itself.
 */
export function whoseCounts(events: LiveEvent[]): string {
  const n = new Map<string, number>();
  for (const e of events) {
    const giving = e.sources.filter((s) => s.launched !== null);
    const names = giving.some((s) => s.official) ? [withThe(e.defender)] : giving.map((s) => s.countFrom ?? s.name);
    for (const name of new Set(names)) n.set(name, (n.get(name) ?? 0) + 1);
  }
  return joinAnd([...n.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k]) => k));
}
