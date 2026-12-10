// The numbers behind the site: which estimate is the headline, what it implies
// about stock left, and a simple delivery/consumption projection.
//
// Pure functions with type-only imports, so the projection can ship to the
// browser for the interactive chart without pulling in zod.
import type { Claim, Munition, MunitionId, Qualifier, Report } from "./schema";

export const WAR_START = "2026-02-28";
/** Ceasefire took effect April 8 after 39 days of air and missile campaign. */
export const CEASEFIRE = "2026-04-08";
export const PHASE1_DAYS = 39;

export interface Range {
  low: number;
  high: number;
}

export interface ClaimRef {
  report: Report;
  claim: Claim;
}

/** A stock-left figure, tied to the claims it came from. */
export interface StockPoint {
  asOf: string;
  remaining: Range;
  qualifier: Qualifier;
  method: "direct" | "prewar-minus-expended";
  /** Deliveries since the war began, added to a prewar-minus-expended figure. */
  delivered?: number;
  basis: ClaimRef[];
}

export interface Headline extends StockPoint {
  prewar: number;
  prewarRef: ClaimRef;
  pctLeft: Range;
  /** Newer claims that couldn't feed the headline (different baseline, or no numbers). */
  newer: ClaimRef[];
}

export const SPECIFICITY: Record<Qualifier, number> = { range: 3, exact: 3, about: 2, "at-most": 1, "at-least": 1 };

/** Flip a qualifier when a number is subtracted from a fixed total. */
export function invert(q: Qualifier): Qualifier {
  return q === "at-least" ? "at-most" : q === "at-most" ? "at-least" : q;
}

export function claimsFor(reports: Report[], id: MunitionId): ClaimRef[] {
  return reports.flatMap((report) =>
    report.claims.filter((c) => c.munition === id).map((claim) => ({ report, claim })),
  );
}

export const mid = (r: Range) => (r.low + r.high) / 2;

const DAY_MS = 86_400_000;

/**
 * Missiles delivered between the start of the war and `asOf` at a steady
 * yearly rate. A prewar count minus what was used leaves these out, though
 * they're in the stockpile too.
 */
export function deliveredSinceWar(asOf: string, perYear: number): number {
  const days = (Date.parse(asOf) - Date.parse(WAR_START)) / DAY_MS;
  return days > 0 && perYear > 0 ? Math.round((perYear * days) / 365.25) : 0;
}

/**
 * The yearly delivery rate to credit prewar-minus-used figures with: what CSIS
 * counts as delivered since the war began, spread over those days. Missiles
 * without a CSIS figure get none, rather than a guess from procurement rates,
 * which ran three times too high for Patriot.
 */
export function sinceWarRate(m: Pick<Munition, "deliveredSinceWar">): number {
  const d = m.deliveredSinceWar;
  if (!d) return 0;
  const days = (Date.parse(d.asOf) - Date.parse(WAR_START)) / DAY_MS;
  return days > 0 ? (d.value * 365.25) / days : 0;
}

/**
 * Every stock-left figure we can state without mixing sources: direct
 * "remaining" claims, plus prewar-minus-expended where one document gives both.
 */
export function stockPoints(refs: ClaimRef[], deliveriesPerYear = 0): StockPoint[] {
  const points: StockPoint[] = [];
  for (const ref of refs) {
    const { claim, report } = ref;
    if (claim.metric === "remaining") {
      points.push({
        asOf: claim.asOf,
        remaining: { low: claim.low!, high: claim.high! },
        qualifier: claim.qualifier!,
        method: "direct",
        basis: [ref],
      });
    } else if (claim.metric === "expended") {
      const prewar = report.claims.find((c) => c.munition === claim.munition && c.metric === "prewar");
      if (!prewar) continue;
      const p = mid({ low: prewar.low!, high: prewar.high! });
      const delivered = deliveredSinceWar(claim.asOf, deliveriesPerYear);
      points.push({
        asOf: claim.asOf,
        remaining: { low: Math.max(0, p - claim.high!) + delivered, high: Math.max(0, p - claim.low!) + delivered },
        qualifier: invert(claim.qualifier!),
        method: "prewar-minus-expended",
        delivered,
        basis: [{ report, claim: prewar }, ref],
      });
    }
  }
  return points.sort((a, b) => a.asOf.localeCompare(b.asOf));
}

function rankPoint(a: StockPoint, b: StockPoint): number {
  return (
    b.asOf.localeCompare(a.asOf) ||
    SPECIFICITY[b.qualifier] - SPECIFICITY[a.qualifier] ||
    b.basis.at(-1)!.report.source.published.localeCompare(a.basis.at(-1)!.report.source.published)
  );
}

/** The prewar figure from the same report as a claim, else the latest one published on or before it. */
export function prewarBaseline(ref: ClaimRef, refs: ClaimRef[]): ClaimRef | undefined {
  const same = refs.find((r) => r.report === ref.report && r.claim.metric === "prewar");
  if (same) return same;
  return refs
    .filter((r) => r.claim.metric === "prewar" && r.report.source.published <= ref.report.source.published)
    .sort((a, b) => b.report.source.published.localeCompare(a.report.source.published))[0];
}

/**
 * The headline: the most recent stock figure, preferring tighter numbers on
 * ties. Claims we can't turn into a count (CNN's percentages on an unstated
 * baseline, "virtually all") are surfaced as `newer` rather than mixed in.
 */
export function headline(reports: Report[], id: MunitionId, deliveriesPerYear = 0): Headline | undefined {
  const refs = claimsFor(reports, id);
  const best = stockPoints(refs, deliveriesPerYear).sort(rankPoint)[0];
  if (!best) return undefined;
  const prewarRef = prewarBaseline(best.basis.at(-1)!, refs);
  if (!prewarRef) return undefined;
  const prewar = mid({ low: prewarRef.claim.low!, high: prewarRef.claim.high! });
  // A zero baseline would make "% left" infinite; treat it as no usable headline.
  if (!(prewar > 0)) return undefined;
  const newer = refs
    .filter((r) => r.claim.asOf > best.asOf && r.claim.metric !== "prewar")
    .sort((a, b) => b.claim.asOf.localeCompare(a.claim.asOf));
  return {
    ...best,
    prewar,
    prewarRef,
    pctLeft: { low: (best.remaining.low / prewar) * 100, high: (best.remaining.high / prewar) * 100 },
    newer,
  };
}

/**
 * Share of the prewar stock fired, in percent. A prewar-minus-used estimate
 * adds deliveries back into what's left, so take them out again: otherwise
 * deliveries would read as missiles not fired.
 */
export function usedPct(h: Pick<Headline, "prewar" | "remaining" | "delivered">): Range {
  const d = h.delivered ?? 0;
  return {
    low: ((h.prewar - (h.remaining.high - d)) / h.prewar) * 100,
    high: ((h.prewar - (h.remaining.low - d)) / h.prewar) * 100,
  };
}

/** Average daily use over the 39-day opening campaign, from the ceasefire tally. */
export function phase1BurnPerDay(reports: Report[], id: MunitionId): number | undefined {
  const atCeasefire = claimsFor(reports, id)
    .filter((r) => r.claim.metric === "expended" && r.claim.asOf === CEASEFIRE)
    .sort((a, b) => SPECIFICITY[b.claim.qualifier!] - SPECIFICITY[a.claim.qualifier!]);
  const c = atCeasefire[0]?.claim;
  return c ? mid({ low: c.low!, high: c.high! }) / PHASE1_DAYS : undefined;
}

// ---------------------------------------------------------------------------
// Projection
// ---------------------------------------------------------------------------

export interface ProjectionInput {
  start: { date: string; low: number; high: number };
  prewar: number;
  /** Deliveries per year from orders already in the pipeline. */
  deliveriesPerYear: number;
  /** The FY2027 rebuild buy: `quantity` missiles at `perYear` from `begin` (YYYY-MM). */
  rebuild?: { quantity: number; begin: string; perYear: number };
  /** A renewed high-intensity campaign. */
  war?: { start: string; days: number; perDay: number };
  /**
   * Ongoing lower-intensity firing from the estimate date on (no published
   * counts exist, so this is a reader's assumption; default none).
   */
  ongoingPerMonth?: number;
  end: string;
}

export interface ProjectionPoint {
  date: string;
  low: number;
  high: number;
}

export interface ProjectionResult {
  points: ProjectionPoint[];
  /** First day each track gets back to the prewar level. */
  recovered: { low?: string; high?: string };
  /** First day each track hits zero, from ongoing firing or the scenario war. */
  depleted: { low?: string; high?: string };
  /** First day of the scenario war on which each track is empty. */
  warDepleted: { low?: string; high?: string };
  /** Missiles the scenario wanted to fire but couldn't (low track). */
  shortfall: number;
}

const toDay = (iso: string) => Math.round(Date.parse(`${iso.length === 7 ? `${iso}-01` : iso}T00:00:00Z`) / DAY_MS);
const fromDay = (d: number) => new Date(d * DAY_MS).toISOString().slice(0, 10);

/**
 * Delivery rate for the rebuild buy: a full lot in `lotMonths`, capped by the
 * share of announced capacity the U.S. gets. Announced capacity covers every
 * buyer, so `usShare` (0-1) scales the cap; 1 assumes the U.S. gets all of it.
 */
export function rebuildRate(lotPerYear: number, capacityPerYear: number | undefined, usShare = 1): number {
  const cap = capacityPerYear === undefined ? Infinity : capacityPerYear * Math.min(1, Math.max(0, usShare));
  return Math.round(Math.min(lotPerYear, cap));
}

/** A full FY2027 lot delivered over `lotMonths`, as a yearly rate, before any capacity cap. */
export function lotPerYear(m: Munition): number | undefined {
  return m.fy27Request ? (m.fy27Request.value * 12) / m.lotMonths.value : undefined;
}

/** Default delivery rate for the rebuild buy: a full lot in `lotMonths`, capped by announced capacity. */
export function defaultRebuildPerYear(m: Munition, usShare = 1): number | undefined {
  const lot = lotPerYear(m);
  return lot === undefined ? undefined : rebuildRate(lot, m.announcedCapacityPerYear?.value, usShare);
}

/**
 * Day-by-day stock for the low and high ends of the starting estimate.
 * Deliveries arrive smoothly; scenario firing can't go below zero (the unmet
 * part is counted as shortfall). Output is sampled on the 1st of each month.
 */
export function project(input: ProjectionInput): ProjectionResult {
  const d0 = toDay(input.start.date);
  const dEnd = toDay(input.end);
  const baseDaily = input.deliveriesPerYear / 365.25;
  const rb = input.rebuild && input.rebuild.quantity > 0 && input.rebuild.perYear > 0 ? input.rebuild : undefined;
  const rbStart = rb ? toDay(rb.begin) : Infinity;
  const rbDaily = rb ? rb.perYear / 365.25 : 0;
  const war = input.war && input.war.days > 0 && input.war.perDay > 0 ? input.war : undefined;
  const warStart = war ? toDay(war.start) : Infinity;
  const warEnd = war ? warStart + war.days : -Infinity;
  const ongoingDaily = input.ongoingPerMonth && input.ongoingPerMonth > 0 ? (input.ongoingPerMonth * 12) / 365.25 : 0;

  let low = input.start.low;
  let high = input.start.high;
  let rbLeft = rb?.quantity ?? 0;
  let shortfall = 0;
  const recovered: ProjectionResult["recovered"] = {};
  const depleted: ProjectionResult["depleted"] = {};
  const warDepleted: ProjectionResult["warDepleted"] = {};
  const points: ProjectionPoint[] = [{ date: input.start.date, low, high }];

  for (let d = d0 + 1; d <= dEnd; d++) {
    let delivered = baseDaily;
    if (d >= rbStart && rbLeft > 0) {
      const add = Math.min(rbDaily, rbLeft);
      rbLeft -= add;
      delivered += add;
    }
    low = Math.max(0, low + delivered - ongoingDaily);
    high = Math.max(0, high + delivered - ongoingDaily);
    if (ongoingDaily > 0) {
      if (low === 0 && !depleted.low) depleted.low = fromDay(d);
      if (high === 0 && !depleted.high) depleted.high = fromDay(d);
    }

    if (d >= warStart && d < warEnd) {
      const want = war!.perDay;
      shortfall += Math.max(0, want - low);
      low = Math.max(0, low - want);
      high = Math.max(0, high - want);
      if (low === 0 && !depleted.low) depleted.low = fromDay(d);
      if (high === 0 && !depleted.high) depleted.high = fromDay(d);
      if (low === 0 && !warDepleted.low) warDepleted.low = fromDay(d);
      if (high === 0 && !warDepleted.high) warDepleted.high = fromDay(d);
    }

    const date = fromDay(d);
    // Recovery only counts once any scenario war is over (warEnd is -Infinity with no war).
    if (d >= warEnd) {
      if (!recovered.low && low >= input.prewar) recovered.low = date;
      if (!recovered.high && high >= input.prewar) recovered.high = date;
    }
    const isMonthStart = date.endsWith("-01");
    const isWarEdge = war && (d === warStart || d === warEnd);
    if (isMonthStart || isWarEdge || d === dEnd) points.push({ date, low, high });
  }

  return { points, recovered, depleted, warDepleted, shortfall: Math.round(shortfall) };
}

/** Days the current stock would last at a given daily rate, with no new deliveries. */
export function daysOfFire(remaining: Range, perDay: number): Range | undefined {
  if (!(perDay > 0)) return undefined;
  return { low: remaining.low / perDay, high: remaining.high / perDay };
}
