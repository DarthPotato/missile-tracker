// The banner's live headline: the newest Iran-war item the feed logged, in a sentence.
import { DRONE_SHORT, type DroneClaim } from "./drones";
import { IRAN_THEATERS, THREAT_LABEL, eventCount, withThe, type LiveEvent } from "./live";

export interface Headline {
  text: string;
  /** When the newest source behind it was posted (ISO). */
  at: string;
}

/** Items older than this, counted from the log's own update time, aren't news. */
const FRESH_MS = 72 * 3_600_000;

const newest = (sources: { posted: string }[]) =>
  sources
    .map((s) => s.posted)
    .sort()
    .at(-1)!;
const range = (r: { low: number; high: number }) => (r.low === r.high ? `${r.low}` : `${r.low}–${r.high}`);
/** "1 cruise missile", "2 cruise missiles". */
const what = (r: { low: number; high: number }, threat: LiveEvent["threat"]) =>
  r.high === 1 ? THREAT_LABEL[threat].replace(/s\b/g, "") : THREAT_LABEL[threat];

function eventText(e: LiveEvent): string | undefined {
  const shot = eventCount(e, "intercepted");
  if (shot) return `${withThe(e.defender)} reports ${range(shot)} ${what(shot, e.threat)} shot down`;
  const fired = eventCount(e, "launched");
  return fired ? `${range(fired)} ${what(fired, e.threat)} reported fired at ${withThe(e.defender)}` : undefined;
}

function claimText(c: DroneClaim): string {
  const type = c.aircraft === "jet" ? (c.model ?? "jet") : DRONE_SHORT[c.aircraft];
  return `${c.claimant} claims ${c.count > 1 ? `${c.count} U.S. ${type}s` : `a U.S. ${type}`} shot down${c.place ? ` near ${c.place}` : ""}`;
}

/**
 * The newest intercept in the Gulf, Israel or the Red Sea, or U.S. aircraft claim, logged within
 * 72 hours of `updated`. With `from` (ISO), only items about attacks on or after that day, posted
 * from that moment on: a banner about one round of fighting shouldn't lead with an older one.
 */
export function latestHeadline(
  events: LiveEvent[],
  claims: DroneClaim[],
  updated: string | null,
  from?: string,
): Headline | undefined {
  if (!updated) return undefined;
  const since = Math.max(Date.parse(updated) - FRESH_MS, from ? Date.parse(from) : -Infinity);
  const day = from?.slice(0, 10) ?? "";
  const items = [
    ...events
      .filter((e) => IRAN_THEATERS.includes(e.theater) && e.date >= day)
      .map((e) => ({ at: newest(e.sources), text: eventText(e) })),
    ...claims.filter((c) => c.date >= day).map((c) => ({ at: newest(c.sources), text: claimText(c) })),
  ].filter((i): i is Headline => !!i.text && Date.parse(i.at) >= since);
  return items.sort((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];
}
