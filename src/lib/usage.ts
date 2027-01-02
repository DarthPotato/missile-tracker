// Munitions reported fired in the fighting, from the live feed: U.S. and Israeli
// strike missiles fired at Iran and its allies, and interceptors fired at what
// they send back. Like the intercept log it publishes without review, every
// count carries the verbatim text it came from, and nothing here feeds the
// vetted stockpile figures.
import { z } from "zod";
import { MUNITION_IDS } from "./schema";
import { IRAN_THEATERS, eventCount, type CountRange, type LiveEvent, type Threat } from "./live";

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "expected YYYY-MM-DD");

/** The tracked missiles, or "other" for anything else named (Arrow 3, "cruise missiles"). */
export const UsedMunition = z.enum([...MUNITION_IDS, "other"]);
export type UsedMunition = z.infer<typeof UsedMunition>;

export const UsageSource = z
  .object({
    kind: z.enum(["telegram", "news"]),
    name: z.string().min(2),
    url: z.url(),
    posted: z.string().min(10),
    count: z.number().int().positive(),
    /** "more than 40" is at-least, "about 40" about, "up to 40" at-most. */
    qualifier: z.enum(["exact", "about", "at-least", "at-most"]),
    /** Who the item says the number comes from ("U.S. officials"), when it isn't the outlet's own. */
    countFrom: z.string().min(2).max(80).optional(),
    quote: z.string().min(8),
  })
  .strict();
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

/** The tracked missiles that are interceptors; the rest are strike weapons. */
const INTERCEPTORS: readonly UsedMunition[] = ["sm3", "sm6", "thaad", "patriot"];
export const roleOf = (m: UsedMunition, fallback: UsageEntry["role"]): UsageEntry["role"] =>
  m === "other" ? fallback : INTERCEPTORS.includes(m) ? "intercept" : "strike";

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");

/** What an entry counts: one weapon, fired by one side, for one day (or one running total). */
export function usageKey(e: Pick<UsageEntry, "date" | "munition" | "label" | "firedBy" | "cumulative">): string {
  const what = e.munition === "other" ? `other-${slug(e.label)}` : e.munition;
  return [e.date, what, slug(e.firedBy), e.cumulative ? "total" : "day"].join("|");
}
export const usageId = (e: Parameters<typeof usageKey>[0]) => slug(usageKey(e).replace(/\|/g, "-"));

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
    for (const s of e.sources) if (!cur.sources.some((x) => x.url === s.url)) cur.sources.push(s);
    cur.from ??= e.from;
  }
  const seen = new Map<string, string>();
  const list = [...byKey.values()].sort((a, b) => a.date.localeCompare(b.date));
  for (const e of list)
    e.sources = e.sources.filter((s) => {
      const k = [s.url, e.munition, e.munition === "other" ? slug(e.label) : "", slug(e.firedBy), e.cumulative].join(
        "|",
      );
      const first = seen.get(k);
      if (first !== undefined && first !== e.date) return false;
      seen.set(k, e.date);
      return true;
    });
  return list
    .filter((e) => e.sources.length > 0)
    .sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
}

/** An entry's count across its sources, as a range. "At most 40" sets no floor. */
export function usageCount(e: UsageEntry): CountRange {
  const lows = e.sources.filter((s) => s.qualifier !== "at-most").map((s) => s.count);
  const all = e.sources.map((s) => s.count);
  return { low: lows.length ? Math.min(...lows) : 0, high: Math.max(...all) };
}

export interface RoundLine {
  munition: UsedMunition;
  label: string;
  role: UsageEntry["role"];
  firedBy: string;
  count: CountRange;
  /** The low end comes from a "more than" or "at least" report. */
  orMore: boolean;
  /** More than one source reports it. */
  corroborated: boolean;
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

/**
 * Munitions reported fired since `from` (ISO), one line per weapon and side.
 * Each day's reports add up across days; a running total for the round replaces the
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
    const days = list.filter((e) => !e.cumulative).reduce((acc, e) => add(acc, usageCount(e)), { low: 0, high: 0 });
    const total = list.filter((e) => e.cumulative).reduce((acc, e) => max(acc, usageCount(e)), { low: 0, high: 0 });
    const e0 = list[0];
    return {
      munition: e0.munition,
      label: e0.munition === "other" ? e0.label : MUNITION_LABEL[e0.munition],
      role: e0.role,
      firedBy: e0.firedBy,
      count: max(days, total),
      orMore: list.some((e) => e.sources.some((s) => s.qualifier === "at-least" && s.count === usageCount(e).low)),
      corroborated: new Set(list.flatMap((e) => e.sources.map((s) => s.name))).size > 1,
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
