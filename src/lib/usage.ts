// Munitions reported fired in the fighting, from the live feed: U.S. and Israeli
// strike missiles fired at Iran and its allies, and interceptors fired at what
// they send back. Like the intercept log it publishes without review, every
// count carries the verbatim text it came from, and nothing here feeds the
// vetted stockpile figures.
import { z } from "zod";
import { MUNITION_IDS } from "./schema";
import { IRAN_THEATERS, eventCount, type CountRange, type LiveEvent, type Threat } from "./live";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "expected YYYY-MM-DD");

/**
 * The tracked missiles, "bomb" for the few very large bombs in BIG_BOMBS, or "other"
 * for anything else named (Arrow 3, "cruise missiles"). Bombs aren't missiles, so
 * they have no stockpile figure on this site and never count as one.
 */
export const UsedMunition = z.enum([...MUNITION_IDS, "bomb", "other"]);
export type UsedMunition = z.infer<typeof UsedMunition>;

export const UsageSource = z
  .object({
    kind: z.enum(["telegram", "news"]),
    name: z.string().min(2),
    url: z.url(),
    posted: z.string().min(10),
    /** Null when the item says the weapon was used but gives no number. Never guessed from "several". */
    count: z.number().int().positive().nullable(),
    /** The count covers only part of the day's firing: one target, one ship, one strike among many. */
    part: z.literal(true).optional(),
    /** The item's own word when it gives no number: "several", "dozens of". */
    amount: z.string().min(2).max(30).optional(),
    /** "more than 40" is at-least, "about 40" about, "up to 40" at-most; "unstated" goes with a null count. */
    qualifier: z.enum(["exact", "about", "at-least", "at-most", "unstated"]),
    /** Who the item says the number comes from ("U.S. officials"), when it isn't the outlet's own. */
    countFrom: z.string().min(2).max(80).optional(),
    quote: z.string().min(8),
  })
  .strict()
  .refine(
    (s) => (s.count === null) === (s.qualifier === "unstated"),
    "a null count goes with unstated, and only with it",
  )
  .refine((s) => s.count === null || s.amount === undefined, "amount is only for items with no number");
export type UsageSource = z.infer<typeof UsageSource>;

export const UsageEntry = z
  .object({
    id: z.string().regex(/^[a-z0-9-]+$/),
    /** The day they were fired; for a running total, the day it's as of. */
    date: isoDate,
    munition: UsedMunition,
    /** The name as reported, for "other" ("Arrow 3", "cruise missiles"). */
    label: z.string().min(2).max(40),
    role: z.enum(["strike", "intercept"]),
    /** Who fired them: "United States", "Israel". */
    firedBy: z.string().min(2),
    /** A total over several days; `from` is the day it counts from, when the item says. */
    cumulative: z.boolean(),
    from: isoDate.nullable(),
    sources: z.array(UsageSource).min(1),
  })
  .strict();
export type UsageEntry = z.infer<typeof UsageEntry>;

export const UsageFile = z
  .object({
    updated: z.string().nullable(),
    entries: z.array(UsageEntry),
  })
  .strict();
export type UsageFile = z.infer<typeof UsageFile>;

export const MUNITION_LABEL: Record<(typeof MUNITION_IDS)[number], string> = {
  tomahawk: "Tomahawk",
  jassm: "JASSM",
  prsm: "PrSM",
  sm3: "SM-3",
  sm6: "SM-6",
  thaad: "THAAD",
  patriot: "Patriot",
};

/** Bombs rare and large enough to log by name. Ordinary bombs are dropped by the hundred and aren't logged. */
export const BIG_BOMBS: readonly { label: string; named: RegExp }[] = [
  { label: "MOAB (GBU-43)", named: /gbu[\s\u2011/-]?43|\bmoabs?\b|massive ordnance air blast|mother of all bombs/i },
  { label: "MOP (GBU-57)", named: /gbu[\s\u2011/-]?57|massive ordnance penetrator|\bMOPs?\b/ },
  { label: "GBU-72", named: /gbu[\s\u2011/-]?72/i },
  { label: "GBU-28", named: /gbu[\s\u2011/-]?28/i },
];

/** The tracked missiles that are interceptors; the rest are strike weapons. */
const INTERCEPTORS: readonly UsedMunition[] = ["sm3", "sm6", "thaad", "patriot"];
export const roleOf = (m: UsedMunition, fallback: UsageEntry["role"]): UsageEntry["role"] =>
  m === "other" ? fallback : INTERCEPTORS.includes(m) ? "intercept" : "strike";

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

const namedByLabel = (m: UsedMunition) => m === "other" || m === "bomb";

/** What an entry counts: one weapon, fired by one side, for one day (or one running total). */
export function usageKey(e: Pick<UsageEntry, "date" | "munition" | "label" | "firedBy" | "cumulative">): string {
  const what = namedByLabel(e.munition) ? `${e.munition}-${slug(e.label)}` : e.munition;
  return [e.date, what, slug(e.firedBy), e.cumulative ? "total" : "day"].join("|");
}
export const usageId = (e: Parameters<typeof usageKey>[0]) => slug(usageKey(e).replace(/\|/g, "-"));

/** A weapon with no number can be in every story of the day; a few sources are enough to show it. */
const UNSTATED_SOURCES = 5;

/**
 * Merge new entries into the log. Reports of the same weapon, side and day are one
 * entry with more sources, compared as a range and never added up; one story is
 * kept only on the first day it was logged.
 */
export function mergeUsage(existing: UsageEntry[], incoming: UsageEntry[]): UsageEntry[] {
  const byKey = new Map<string, UsageEntry>();
  for (const e of [...existing, ...incoming]) {
    const k = usageKey(e);
    const cur = byKey.get(k);
    if (!cur) {
      byKey.set(k, structuredClone(e));
      continue;
    }
    for (const s of e.sources) {
      const at = cur.sources.findIndex((x) => x.url === s.url);
      if (at < 0) cur.sources.push(s);
      // The same item read twice: keep the reading that has a number.
      else if (cur.sources[at].count === null && s.count !== null) cur.sources[at] = s;
    }
    cur.from ??= e.from;
  }
  const seen = new Map<string, string>();
  const list = [...byKey.values()].sort((a, b) => a.date.localeCompare(b.date));
  for (const e of list)
    e.sources = e.sources.filter((s) => {
      const k = [s.url, e.munition, namedByLabel(e.munition) ? slug(e.label) : "", slug(e.firedBy), e.cumulative].join(
        "|",
      );
      const first = seen.get(k);
      if (first !== undefined && first !== e.date) return false;
      seen.set(k, e.date);
      return true;
    });
  for (const e of list) {
    let unstated = 0;
    e.sources = e.sources.filter((s) => s.count !== null || ++unstated <= UNSTATED_SOURCES);
  }
  return list
    .filter((e) => e.sources.length > 0)
    .sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
}

/**
 * An entry's count across its sources, as a range. "At most 40" sets no floor, and a
 * source with no number adds nothing. A count for one target or one ship is only a
 * floor under the fuller counts, never added to them.
 */
export function usageCount(e: UsageEntry): CountRange {
  const counted = e.sources.flatMap((s) => (s.count === null ? [] : [{ ...s, count: s.count }]));
  if (!counted.length) return { low: 0, high: 0 };
  const floors = counted.filter((s) => s.qualifier !== "at-most");
  const whole = floors.filter((s) => !s.part).map((s) => s.count);
  const part = floors.filter((s) => s.part).map((s) => s.count);
  return {
    low: Math.max(whole.length ? Math.min(...whole) : 0, ...part),
    high: Math.max(...counted.map((s) => s.count)),
  };
}

export interface RoundLine {
  munition: UsedMunition;
  label: string;
  role: UsageEntry["role"];
  firedBy: string;
  /** 0 to 0 when nobody has given a number. */
  count: CountRange;
  /** The low end comes from a "more than" or "at least" report. */
  orMore: boolean;
  /** More than one source gives a number. */
  corroborated: boolean;
  /** The only numbers reported cover part of the firing, or come from a single report: a minimum, not a total. */
  partial: boolean;
  /** Reported used with no number: the words reports use ("several"), empty when they use none. Undefined when every report has a number. */
  unstated?: string[];
  entries: UsageEntry[];
}

const add = (a: CountRange, b: CountRange): CountRange => ({ low: a.low + b.low, high: a.high + b.high });
const max = (a: CountRange, b: CountRange): CountRange => ({
  low: Math.max(a.low, b.low),
  high: Math.max(a.high, b.high),
});

/**
 * Whether an item belongs to the round that began at `from`. Anything dated a later day does.
 * On the first day itself, only what was posted since: that day also holds older attacks.
 */
const inRound = (date: string, sources: { posted: string }[], from: string) =>
  date > from.slice(0, 10) ||
  (date === from.slice(0, 10) && sources.some((s) => Date.parse(s.posted) >= Date.parse(from)));

/** Iran and its allies shooting down the other side's drones: real intercepts, but not of Iran's fire. */
const IRAN_SIDE = /^(iran|houthis?|yemen(i armed forces)?|hezbollah)$/i;

/** An intercept of what Iran and its allies fired. Jordan sits outside the three theaters but is under the same fire. */
const ofIransFire = (e: LiveEvent) =>
  (IRAN_THEATERS.includes(e.theater) || e.defender === "Jordan") && !IRAN_SIDE.test(e.defender);

const overlaps = (a: CountRange, b: CountRange) => a.low <= b.high && b.low <= a.high;
const nextDay = (d: string) => new Date(Date.parse(d) + 86_400_000).toISOString().slice(0, 10);

/**
 * Add up one weapon's days, counting one strike once when outlets date it differently.
 * A round that opens late in the UTC day is already the next day in Iran, so reports
 * dated either day are of the same opening night: compared, not added. After that, a
 * count matching the day before's is that report carried over, for one day. Big bombs
 * are never added up: stories about one drop run for days, each under its own date, so
 * the count is the most any report gives.
 */
function sumDays(list: UsageEntry[], from: string): CountRange {
  const opening = Number(from.slice(11, 13)) >= 12 ? from.slice(0, 10) : undefined;
  const days = list
    .map((e) => ({ date: e.date, count: usageCount(e) }))
    .filter((d) => d.count.high > 0)
    .sort((a, b) => a.date.localeCompare(b.date));
  if (list.every((e) => e.munition === "bomb")) return days.map((d) => d.count).reduce(max, { low: 0, high: 0 });
  const strikes: { last: string; counts: CountRange[]; carried: boolean }[] = [];
  for (const d of days) {
    const prev = strikes.at(-1);
    const follows = prev !== undefined && nextDay(prev.last) === d.date;
    if (follows && prev.last === opening) {
      prev.counts.push(d.count);
      prev.last = d.date;
    } else if (follows && !prev.carried && prev.counts.some((c) => overlaps(c, d.count))) {
      prev.counts.push(d.count);
      prev.last = d.date;
      prev.carried = true;
    } else strikes.push({ last: d.date, counts: [d.count], carried: false });
  }
  return strikes.map((s) => s.counts.reduce(max)).reduce(add, { low: 0, high: 0 });
}

/**
 * Munitions reported fired since `from` (ISO), one line per weapon and side.
 * Each day's reports add up across days (see sumDays); a running total for the round replaces the
 * sum when it's higher, and is never added to it, so nothing is counted twice.
 */
export function roundUsage(entries: UsageEntry[], from: string): RoundLine[] {
  const groups = new Map<string, UsageEntry[]>();
  for (const e of entries) {
    if (!inRound(e.date, e.sources, from)) continue;
    if (e.cumulative && !(e.from && e.from >= from.slice(0, 10))) continue;
    const k = usageKey({ ...e, date: "", cumulative: false });
    groups.set(k, [...(groups.get(k) ?? []), e]);
  }
  const lines = [...groups.values()].map((list): RoundLine => {
    const days = sumDays(
      list.filter((e) => !e.cumulative),
      from,
    );
    const total = list.filter((e) => e.cumulative).reduce((acc, e) => max(acc, usageCount(e)), { low: 0, high: 0 });
    const e0 = list[0];
    const sources = list.flatMap((e) => e.sources);
    const numbered = sources.filter((s) => s.count !== null);
    const unstated = sources.filter((s) => s.count === null);
    const counted = new Set(numbered.map((s) => s.name));
    return {
      munition: e0.munition,
      label: e0.munition === "other" || e0.munition === "bomb" ? e0.label : MUNITION_LABEL[e0.munition],
      role: e0.role,
      firedBy: e0.firedBy,
      count: max(days, total),
      orMore: list.some((e) => e.sources.some((s) => s.qualifier === "at-least" && s.count === usageCount(e).low)),
      corroborated: counted.size > 1,
      partial:
        numbered.length > 0 && !list.some((e) => e.cumulative) && (counted.size === 1 || numbered.every((s) => s.part)),
      ...(unstated.length ? { unstated: [...new Set(unstated.flatMap((s) => s.amount ?? []))] } : {}),
      entries: list,
    };
  });
  return lines.sort((a, b) => b.count.high - a.count.high);
}

/** Missiles, not drones: each one shot down took at least one interceptor. */
const MISSILES: readonly Threat[] = ["ballistic", "cruise"];

export interface RoundIntercepts {
  /** Iranian (and allied) drones and missiles reported fired. */
  launched: CountRange;
  intercepted: CountRange;
  /** Ballistic and cruise missiles reported shot down. */
  missilesDown: CountRange;
  events: LiveEvent[];
}

/** What the intercept log says about the round: fired at, shot down, and missiles among them. */
export function roundIntercepts(events: LiveEvent[], from: string): RoundIntercepts {
  const inIt = events.filter((e) => ofIransFire(e) && inRound(e.date, e.sources, from));
  const sum = (list: LiveEvent[], field: "launched" | "intercepted") =>
    list.reduce((acc, e) => add(acc, eventCount(e, field) ?? { low: 0, high: 0 }), { low: 0, high: 0 });
  return {
    launched: sum(inIt, "launched"),
    intercepted: sum(inIt, "intercepted"),
    missilesDown: sum(
      inIt.filter((e) => MISSILES.includes(e.threat)),
      "intercepted",
    ),
    events: inIt,
  };
}

/**
 * Interceptors used this round, at least: the larger of the interceptors reports say
 * were fired and one for every missile reported shot down. Taking the larger, not the
 * sum, keeps a missile and the interceptor fired at it from being counted twice.
 * Crews often fire more than one at a ballistic missile, so the real figure is higher.
 */
export function interceptorsAtLeast(lines: RoundLine[], intercepts: RoundIntercepts): number {
  const stated = lines.filter((l) => l.role === "intercept").reduce((n, l) => n + l.count.low, 0);
  return Math.max(stated, intercepts.missilesDown.low);
}
